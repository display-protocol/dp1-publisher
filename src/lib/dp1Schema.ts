/**
 * DP-1 schema validation (dp1-js, the spec's own JSON Schemas) of a document about to be signed.
 * Runs on the canonical bytes, so what is checked is exactly what is published.
 */

import {
  ErrValidation,
  ValidateChannel,
  ValidatePlaylistWithContentRatingExtension,
  ValidatePlaylistWithPlaylistsAndContentRatingExtensions,
} from 'dp1-js'

const UNSIGNED = { requireSignatures: false }

/** `/items/0/contentRating` → `items[0].contentRating`, as the rest of the app names fields. */
function fieldName(path: string): string {
  const name = path.replace(/\/(\d+)/g, '[$1]').replace(/\//g, '.').replace(/^\./, '')
  return name || 'document'
}

type SchemaDetail = { path: string; message: string }

/**
 * What a validator refused. `schemaRan` is false when it stopped before its JSON Schema ran — dp1-js
 * first refuses a number it cannot carry exactly (an unsafe `seriesId`), with that one detail — and
 * then says nothing about any other member. dp1-js throws the bare `ErrValidation` message only for
 * the schema's own failures; every earlier stop appends to it. Pinned by documentJson.test.ts.
 */
function failureOf(validate: () => void): { details: SchemaDetail[]; schemaRan: boolean } {
  try {
    validate()
    return { details: [], schemaRan: true }
  } catch (err) {
    const details = (err as { details?: SchemaDetail[] }).details
    if (!details?.length) throw err
    return { details, schemaRan: (err as Error).message === ErrValidation.message }
  }
}

const describe = (details: SchemaDetail[]): string[] => [
  ...new Set(details.map((d) => `${fieldName(d.path)} ${d.message}`)),
]

const errorsOf = (validate: () => void): string[] => describe(failureOf(validate).details)

/** The schema validator's wording for a member of the wrong JSON type. Pinned by documentJson.test.ts. */
const WRONG_TYPE = /^must be (string|number|integer|boolean|object|array)\b/

/** The value a JSON pointer names. */
function valueAt(doc: unknown, path: string): unknown {
  return path
    .split('/')
    .filter(Boolean)
    .reduce<unknown>(
      (v, key) => (v as Record<string, unknown> | undefined)?.[key.replace(/~1/g, '/').replace(/~0/g, '~')],
      doc
    )
}

/**
 * Members of a *pasted* document whose JSON type the DP-1 schema does not allow. Run before anything
 * renders the document: the summary and the forms read it as a typed Playlist / Channel.
 *
 * Types only — and whatever stops the validator before it checks any type (`failureOf`), since an
 * unchecked document is not one with no type errors. A paste may still lack what the pipeline fills
 * in (id, slug, created, …) or carry blank inputs it leaves out, so every other rule waits for
 * `playlistSchemaErrors` / `channelSchemaErrors` on the bytes about to be signed. Playlists are always
 * held to the schema with extensions, because the page reads those members whatever the feed supports.
 */
export function pastedTypeErrors(kind: 'playlist' | 'channel', doc: object): string[] {
  const { details, schemaRan } = failureOf(() =>
    kind === 'playlist'
      ? ValidatePlaylistWithPlaylistsAndContentRatingExtensions(doc, UNSIGNED)
      : ValidateChannel(doc, UNSIGNED)
  )
  // A `null` member is an absent one to the pipeline; a `null` list entry is not an entry at all.
  const nullMember = (path: string) => valueAt(doc, path) === null && !/\/\d+$/.test(path)
  if (!schemaRan) return describe(details)
  return describe(details.filter((d) => WRONG_TYPE.test(d.message) && !nullMember(d.path)))
}

/** `extensions` picks the schema the feed applies: core alone, or with the playlists extension. */
export function playlistSchemaErrors(doc: object, extensions: boolean): string[] {
  return errorsOf(() =>
    extensions
      ? ValidatePlaylistWithPlaylistsAndContentRatingExtensions(doc, UNSIGNED)
      : ValidatePlaylistWithContentRatingExtension(doc, UNSIGNED)
  )
}

export function channelSchemaErrors(doc: object): string[] {
  return errorsOf(() => ValidateChannel(doc, UNSIGNED))
}
