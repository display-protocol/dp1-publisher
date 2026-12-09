/**
 * Build the JSON object the feed hashes for playlist (curator) signatures.
 *
 * The feed (https://github.com/display-protocol/dp1-feed-v2) verifies over the
 * bytes it is sent and stores the document without content changes, so the
 * shape produced here is what gets published, not a prediction of a server
 * re-marshal. The rules below therefore describe the wire contract we choose
 * to emit, mirroring dp1-go's `omitempty` conventions so a document round-trips
 * through typed tooling unchanged:
 * - identity.Entity: omit empty `url` ([entityWire])
 * - `summary` / `coverImage`: omit when empty
 * - `curators`: omit when length 0
 * - **only listed fields are emitted, recursively**: unknown keys at any level —
 *   top-level, inside items, inside item.display, inside defaults,
 *   inside dynamicQuery, etc. — are dropped before hashing. The feed decodes a
 *   submission strictly against its request models (dp1-go's document
 *   structs): a member they do not declare is a 400 naming the field, never a
 *   silent drop. So the list must stay inside what the feed's dp1-go knows, or
 *   a paste with a stray key fails the publish; and it is also the only place
 *   a legitimate field can go missing: a spec field absent from the list is
 *   signed away silently (see `displayAt`, `inlineManifest`, `contentRating`
 *   below, each once lost this way).
 */

import { entityWire, linkWire } from '@/lib/dp1EntityWire'
import { stripSignatureFields } from '@/lib/signing'
import { generateSlug } from '@/lib/utils'
import type { Entity, Playlist } from '@/types/dp1'

// ----------------------------------------------------------------------------
// Whitelists — mirror the typed shapes in `src/types/dp1.ts`. Anything outside
// the named keys is dropped before hashing. `override`, `userOverrides`, and
// dictionary-typed fields like `headers` are *intentional* open shapes and
// are passed through verbatim by being listed (the pickFields helper copies
// values, not their inner keys).
// ----------------------------------------------------------------------------

const PLAYLIST_FIELDS: readonly string[] = [
  // Core
  'dpVersion',
  'id',
  'slug',
  'title',
  'created',
  'defaults',
  'items',
  // playlists-extension v0.1
  'curators',
  'summary',
  'coverImage',
  'dynamicQuery',
  'note',
  // playlists-extension §3.5.2 / §3.7 / §3.8 and dp1#55 (dp1-go v0.8.0
  // Playlist.OpenAt / Links / Visibility / Satellites). Absent from this list
  // they were signed away silently — and `visibility` is the one that turns a
  // replace of an unlisted playlist into a public one, because absent means
  // public. `links` and `satellites` are handled structurally below.
  'openAt',
  'links',
  'visibility',
  'satellites',
]

const SATELLITE_FIELDS: readonly string[] = ['playlist', 'kind', 'title', 'note']

const PLAYLIST_ITEM_FIELDS: readonly string[] = [
  'id',
  'slug',
  'title',
  'source',
  'duration',
  'license',
  'ref',
  // `refHash` is the integrity hash §3.6 requires for a manifest served over
  // mutable HTTPS (dp1-go PlaylistItem.RefHash, `omitempty`). It was once
  // missing from this list, which signed the hash away silently.
  'refHash',
  'override',
  'display',
  'repro',
  'provenance',
  'note',
  // playlists-extension §3.5.2 (dp1-go v0.5.1 PlaylistItem.DisplayAt,
  // `json:"displayAt,omitempty"`). Absent from this list it was silently
  // stripped before hashing, so published playlists lost their schedule.
  'displayAt',
  // playlists-extension §3.6 (dp1-go v0.6.0 PlaylistItem.InlineManifest,
  // `json.RawMessage json:"inlineManifest,omitempty"`). An open shape like
  // `override`: listed here so the whole value is copied verbatim, and
  // deliberately given no nested `*_FIELDS` list. dp1-go carries these bytes
  // as raw JSON rather than a typed struct, so a key inside the manifest is
  // never "unknown" to the feed and filtering here would only lose manifest
  // data — the exact inverse of the omitempty stripping the other blocks need.
  'inlineManifest',
  // Content Rating Extension v0.1.0 (dp1 extensions/content-rating): a signed,
  // per-item audience label. `contentRating` is an open string vocabulary
  // (`general` | `mature` defined; unknown values read as unrated by
  // consumers) and `contentReasons` is free text in the curator's words. Both
  // pass through verbatim: the feed stores what it is sent, and the FF1 hides
  // an item only when this label says `mature`, so dropping it here silently
  // un-labels a work the curator meant to hide (dp1-publisher#25). The feed
  // declares both members from dp1-go v0.6.2 on; against an older feed the
  // item is refused with a 400 naming the field, which is the failure we
  // want — loud, at publish time — rather than a hidden work shown.
  'contentRating',
  'contentReasons',
]

const PLAYLIST_DEFAULTS_FIELDS: readonly string[] = ['display', 'license', 'duration']

const DISPLAY_PREFS_FIELDS: readonly string[] = [
  'scaling',
  'margin',
  'background',
  'autoplay',
  'loop',
  'imageRendering',
  'interaction',
  'userOverrides',
]

const INTERACTION_FIELDS: readonly string[] = ['keyboard', 'mouse']

// `keyboard` is a string array (no keys to filter); `mouse` is a typed struct.
const INTERACTION_MOUSE_FIELDS: readonly string[] = ['click', 'scroll', 'drag', 'hover']

const NOTE_FIELDS: readonly string[] = ['text', 'duration', 'title', 'author']

// NOTE: `engineVersion` is deliberately NOT whitelisted below — dp1-go's
// ReproBlock.EngineVersion is `map[string]string` (arbitrary engine names),
// an intentional open dictionary like `headers`/`userOverrides`/`override`.
const REPRO_FIELDS: readonly string[] = ['engineVersion', 'seed', 'assetsSHA256', 'frameHash']

const REPRO_FRAME_HASH_FIELDS: readonly string[] = ['sha256', 'phash']

const PROVENANCE_FIELDS: readonly string[] = ['type', 'contract', 'dependencies']

// `chainId` (DP-1 v1.2.0) is declared on ProvenanceContract and ProvenanceDep from dp1-go
// v0.10.0. A feed on an older dp1-go rejects it as an unknown field, so this list assumes the
// feed runs v0.10.0 or later.
const PROVENANCE_DEPENDENCY_FIELDS: readonly string[] = ['chain', 'chainId', 'standard', 'uri']

const PROVENANCE_CONTRACT_FIELDS: readonly string[] = [
  'chain',
  'chainId',
  'standard',
  'address',
  'seriesId',
  'tokenId',
  'uri',
  'metaHash',
]

const DYNAMIC_QUERY_FIELDS: readonly string[] = [
  'profile',
  'endpoint',
  'method',
  'headers',
  'query',
  'responseMapping',
]

const RESPONSE_MAPPING_FIELDS: readonly string[] = ['itemsPath', 'itemSchema', 'itemMap']

/** Copy only whitelisted top-level keys from `obj`. Pass-through values verbatim. */
function pickFields(
  obj: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of fields) {
    if (k in obj) out[k] = obj[k]
  }
  return out
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Mirror Go `json:",omitempty"` on value-typed struct fields: json.Marshal
 * drops "", false, and empty slices. The feed verifies and stores the bytes we
 * send, so a zero value kept here would publish fine — it would just publish a
 * shape dp1-go's own marshal never produces, so Go tooling could not
 * reproduce the signed bytes from the decoded document. Emit what Go would.
 *
 * Only safe on structs whose fields are ALL value-typed omitempty in dp1-go
 * (FrameHash, ProvenanceDep). Pointer-typed fields (e.g. DisplayPrefs.Autoplay
 * and, from dp1-go v0.8.0, MousePrefs' `*bool`) marshal as explicit false and
 * must NOT go through this.
 */
function dropOmitemptyZeros(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v === '' || v === false) continue
    if (Array.isArray(v) && v.length === 0) continue
    out[k] = v
  }
  return out
}

/** Whitelist a Note; `author` is an Entity and goes through [entityWire]. */
function canonicalNote(n: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(n)) return undefined
  const out = pickFields(n, NOTE_FIELDS)
  if (isPlainObject(out.author)) out.author = entityWire(out.author as unknown as Entity)
  else delete out.author
  // `title string omitempty`
  if (out.title === '') delete out.title
  return out
}

/** Recursively whitelist a DisplayPrefs object. */
function canonicalDisplayPrefs(d: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(d)) return undefined
  const out = pickFields(d, DISPLAY_PREFS_FIELDS)
  if (isPlainObject(out.interaction)) {
    const interaction = pickFields(out.interaction, INTERACTION_FIELDS)
    // `keyboard: []` and a mouse flag's explicit `false` are kept: a higher layer
    // (item over defaults) states them to revoke what a lower one enabled, and
    // dp1-go v0.8.0 preserves both. Absent means "says nothing", not false.
    if (isPlainObject(interaction.mouse)) {
      interaction.mouse = pickFields(interaction.mouse, INTERACTION_MOUSE_FIELDS)
    }
    out.interaction = interaction
  }
  return out
}

/** Recursively whitelist a PlaylistItem. */
function canonicalPlaylistItem(item: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(item)) return undefined
  const out = pickFields(item, PLAYLIST_ITEM_FIELDS)
  if ('display' in out) out.display = canonicalDisplayPrefs(out.display)
  // `RefHash string omitempty`
  if (out.refHash === '') delete out.refHash
  if (isPlainObject(out.note)) out.note = canonicalNote(out.note)
  // `DisplayAt *string omitempty` — Go omits only a nil pointer, so JSON null
  // is dropped pre-hash: it is the one value Go's marshal cannot emit for
  // this field. An empty string round-trips verbatim through the pointer, so
  // it is deliberately NOT dropped.
  if (out.displayAt === null) delete out.displayAt
  // `inlineManifest` gets no such treatment, and that asymmetry is deliberate.
  // `json.RawMessage` implements Unmarshaler, so Go hands it the literal bytes
  // `null` — a non-empty slice that `omitempty` does not drop and that
  // marshals back as `"inlineManifest":null`. Verified against dp1-go v0.6.0:
  // null, `{}`, unknown keys, and present-but-empty strings all survive a Go
  // round trip untouched, so we must not touch them either.
  if (isPlainObject(out.repro)) {
    const repro = pickFields(out.repro, REPRO_FIELDS)
    // engineVersion is an open dictionary (map[string]string) — pass keys
    // verbatim; Go's map omitempty only drops an *empty* map.
    if (
      isPlainObject(repro.engineVersion) &&
      Object.keys(repro.engineVersion).length === 0
    ) {
      delete repro.engineVersion
    }
    if (repro.seed === '') delete repro.seed // `string omitempty`
    if (Array.isArray(repro.assetsSHA256) && repro.assetsSHA256.length === 0) {
      delete repro.assetsSHA256 // `[]string omitempty`
    }
    if (isPlainObject(repro.frameHash)) {
      repro.frameHash = dropOmitemptyZeros(
        pickFields(repro.frameHash, REPRO_FRAME_HASH_FIELDS)
      )
    }
    out.repro = repro
  }
  if (isPlainObject(out.provenance)) {
    const prov = pickFields(out.provenance, PROVENANCE_FIELDS)
    if (isPlainObject(prov.contract)) {
      prov.contract = pickFields(prov.contract, PROVENANCE_CONTRACT_FIELDS)
    }
    if (Array.isArray(prov.dependencies)) {
      // Array elements are typed structs too — filter each one, dropping
      // non-object entries the feed's typed unmarshal could never carry.
      // ProvenanceDep fields are all `string omitempty` → zero-strip each.
      const deps = (prov.dependencies as unknown[])
        .filter(isPlainObject)
        .map((dep) => dropOmitemptyZeros(pickFields(dep, PROVENANCE_DEPENDENCY_FIELDS)))
      // `[]ProvenanceDep omitempty` — the feed drops an empty slice entirely.
      if (deps.length > 0) prov.dependencies = deps
      else delete prov.dependencies
    }
    out.provenance = prov
  }
  return out
}

/**
 * Plain object to pass to signDocument() for playlists (no top-level signatures).
 */
export function playlistUnsignedPayloadForSigning(p: Playlist): Record<string, unknown> {
  const stripped = stripSignatureFields(p as object) as Record<string, unknown>
  const stable = JSON.parse(JSON.stringify(stripped)) as Record<string, unknown>

  // Step 1: whitelist the top level.
  const out = pickFields(stable, PLAYLIST_FIELDS)

  // Step 2: whitelist nested typed structures so unknown fields can't survive
  // through items / defaults / dynamicQuery / note while the feed's typed
  // unmarshal drops them.
  if (Array.isArray(out.items)) {
    out.items = (out.items as unknown[]).map(canonicalPlaylistItem).filter(Boolean)
  }
  if (isPlainObject(out.defaults)) {
    const defaults = pickFields(out.defaults, PLAYLIST_DEFAULTS_FIELDS)
    if ('display' in defaults) defaults.display = canonicalDisplayPrefs(defaults.display)
    out.defaults = defaults
  }
  if (isPlainObject(out.dynamicQuery)) {
    const dq = pickFields(out.dynamicQuery, DYNAMIC_QUERY_FIELDS)
    if (isPlainObject(dq.responseMapping)) {
      dq.responseMapping = pickFields(dq.responseMapping, RESPONSE_MAPPING_FIELDS)
    }
    out.dynamicQuery = dq
  }
  if (isPlainObject(out.note)) out.note = canonicalNote(out.note)

  // Playlist-level links / satellites: typed structs in dp1-go, so filter each
  // element; both are `omitempty` slices, so an empty array is dropped.
  if (Array.isArray(out.links)) {
    const links = (out.links as unknown[]).map(linkWire).filter(Boolean)
    if (links.length > 0) out.links = links
    else delete out.links
  }
  if (Array.isArray(out.satellites)) {
    const sats = (out.satellites as unknown[])
      .filter(isPlainObject)
      .map((s) => {
        const sat = pickFields(s, SATELLITE_FIELDS)
        // `title` / `note` are `string omitempty`; `playlist` / `kind` are always emitted.
        if (sat.title === '') delete sat.title
        if (sat.note === '') delete sat.note
        return sat
      })
    if (sats.length > 0) out.satellites = sats
    else delete out.satellites
  }
  // `openAt string omitempty`
  if (out.openAt === '' || out.openAt === null) delete out.openAt
  // `Visibility *string omitempty`: only nil is omitted, "" is kept (and means
  // unlisted), so drop JSON null alone.
  if (out.visibility === null) delete out.visibility

  // Step 3: curators are mapped through entityWire (drops empty url).
  if (Array.isArray(out.curators) && (out.curators as unknown[]).length > 0) {
    out.curators = (out.curators as Entity[]).map((c) => entityWire(c))
  } else {
    delete out.curators
  }

  // Step 4: omitempty on optional blank strings.
  for (const key of ['summary', 'coverImage'] as const) {
    const v = out[key]
    if (typeof v === 'string' && v.trim() === '') {
      delete out[key]
    }
  }

  // Step 5: default the slug, mirroring channelUnsignedPayloadForSigning and
  // playlistGroupUnsignedPayloadForSigning. The composition form runs
  // generateSlug itself, but the review-and-sign paste path does not — without
  // this a pasted playlist would publish with whatever slug (or none) the
  // author happened to include and hit the feed's global slug namespace
  // uncontrolled. generateSlug is idempotent for a document that already
  // carries a slug (it slugifies and returns it), so form-tab and edit-tab
  // documents keep their existing URL.
  const titleForSlug = typeof out.title === 'string' ? out.title : ''
  const idForSlug = typeof out.id === 'string' ? out.id : ''
  const existingSlug = typeof out.slug === 'string' ? out.slug : undefined
  out.slug = generateSlug(titleForSlug, idForSlug, existingSlug)

  return out
}
