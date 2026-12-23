/**
 * DP-1 schema validation (dp1-js, the spec's own JSON Schemas) of a document about to be signed.
 * Runs on the canonical bytes, so what is checked is exactly what is published.
 */

import {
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

function errorsOf(validate: () => void): string[] {
  try {
    validate()
    return []
  } catch (err) {
    const details = (err as { details?: Array<{ path: string; message: string }> }).details
    if (!details?.length) throw err
    return [...new Set(details.map((d) => `${fieldName(d.path)} ${d.message}`))]
  }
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
