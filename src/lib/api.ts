/**
 * Feed Server API Client
 * Base URL: https://feed.feralfile.com
 */

import type { Playlist, Channel } from '@/types/dp1'
import type { SignedIntent } from '@/lib/replaceIntent'

/** Base feed origin, no trailing slash (matches `VITE_FEED_BASE_URL` when set). */
export function getFeedBaseUrl(): string {
  return String(import.meta.env.VITE_FEED_BASE_URL || 'https://feed.feralfile.com').replace(
    /\/$/,
    ''
  )
}

const FEED_BASE_URL = getFeedBaseUrl()

/** GET /api/v1 — deployment metadata including `extensionsEnabled` (see https://github.com/display-protocol/dp1-feed-v2/blob/main/api/openapi.yaml). */
export interface FeedApiMetadata {
  name?: string
  version?: string
  description?: string
  extensionsEnabled: boolean
}

export async function getFeedApiMetadata(): Promise<FeedApiMetadata> {
  const base = getFeedBaseUrl()
  const response = await fetch(`${base}/api/v1`)
  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || 'Failed to load feed metadata',
      response.status,
      error.error
    )
  }
  const data = (await response.json()) as { extensionsEnabled?: boolean }
  return {
    extensionsEnabled: data.extensionsEnabled !== false,
  }
}

/** GET resource URL for a playlist (API accepts UUID or slug). */
export function feedPlaylistResourceUrl(idOrSlug: string): string {
  return `${FEED_BASE_URL}/api/v1/playlists/${encodeURIComponent(idOrSlug.trim())}`
}

/** GET resource URL for a channel (API accepts UUID or slug). */
export function feedChannelResourceUrl(idOrSlug: string): string {
  return `${FEED_BASE_URL}/api/v1/channels/${encodeURIComponent(idOrSlug.trim())}`
}

/**
 * Local dev only: set `VITE_DEBUG_MODE=true` in `.env` while running the Vite dev server.
 * Disabled in production builds (`import.meta.env.DEV` is false).
 */
export function isDebugMode(): boolean {
  return (
    import.meta.env.DEV === true &&
    String(import.meta.env.VITE_DEBUG_MODE ?? '').toLowerCase() === 'true'
  )
}

export class FeedAPIError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message)
    this.name = 'FeedAPIError'
  }
}

/**
 * Translate raw feed/HTTP errors into messages a non-developer can act on.
 * Use for publish/update toasts so the surface never shows raw Postgres or
 * protocol-level signature complaints.
 */
/**
 * The feed's bare "not an owner" refusal, which the wrong-wallet copy already paraphrases in full.
 *
 * Detailed refusals are this sentence plus a `: <detail>` suffix, so only an exact match may be treated
 * as paraphrased — see friendlyPublishError.
 */
const PLAIN_NOT_OWNER_REASON = 'request is not signed by an owner of the resource'

/** Normalizes a feed message for exact comparison: trimmed, trailing period dropped. */
function normalizeFeedReason(message: string): string {
  return message.trim().replace(/\.+$/, '')
}

export function friendlyPublishError(
  err: unknown,
  kind: 'playlist' | 'channel',
  intent: 'create' | 'update'
): string {
  const noun = kind

  // Channels sign as publisher; playlists sign as curator. The wrong-wallet
  // create-mode message must point users at the right field.
  const signerField = kind === 'channel' ? 'publisher' : 'curator'

  if (err instanceof FeedAPIError) {
    const raw = err.message || ''
    const lower = raw.toLowerCase()

    // Ownership refusals carry a specific reason; keep it.
    //
    // The feed decides who may mutate a resource from the document itself, and says which of the rules
    // failed. Collapsing those into "different wallet" (below) replaces a correct diagnosis with a wrong
    // one: in every case here the connected wallet IS an owner, so the user is told to reconnect a wallet
    // that would change nothing, while the real fault — the owner set, or the signature's role — goes
    // unmentioned. Checked before the wrong-wallet branch because they arrive as 403 too.
    //
    // Matched on the message text, which couples this to the feed's wording. That is a real cost and it
    // was the only option: all three arrive as HTTP 403 with `error: "forbidden"`, so the machine-readable
    // half of the response cannot tell them apart, and matching it would collapse them again. The phrases
    // below are the stable part of the feed's sentinel errors (ErrOwnerRemoved, ErrOwnerConsentRequired,
    // and the non-owner-role detail on ErrNotResourceOwner), not incidental prose. `owner is immutable`
    // additionally covers feeds still running the older exact-set-equality rule, whose message differs.
    //
    // A wording change or a new ownership rule therefore stops matching here and falls through to the
    // authorization fallback below, which keeps the feed's own sentence appended to its copy. That is what
    // makes the coupling survivable: an unmatched reason degrades to "generic advice plus the server's
    // words", never to advice that hides them. A distinct error code per rule would remove the coupling
    // and is worth asking the feed for; until then this is checked by a test using a live feed response
    // and one using an unrecognized reason.
    const ownerRole = kind === 'channel' ? 'publisher' : 'curator'
    // The key path, not the enclosing field: ownership is compared by key, so a publisher pointed at
    // `publisher` is left to guess whether the name, url or key is at fault. Channels carry one owner in
    // `publisher.key`; playlists carry many in `curators[].key`.
    const ownerField = kind === 'channel' ? 'publisher.key' : 'curators[].key'

    // An owner key signed, but not in the owner role. Being named is a claim; signing as curator /
    // publisher is the proof, and the feed needs both.
    if (lower.includes('non-owner role')) {
      return (
        `Your wallet is an owner of this ${noun}, but it signed under the wrong role. ` +
        `The feed accepts a mutation only from a signature in the "${ownerRole}" role. ` +
        `Feed said: ${raw}`
      )
    }

    // A replace that drops a stored owner. Owners may be added, never removed.
    if (lower.includes('owners cannot be removed')) {
      return (
        `This ${noun} would lose an owner. A replace may add owners but never remove them, and ` +
        `"${ownerField}" in your document omits one the feed has stored. Restore the missing ` +
        `key (names may change; keys may not) and try again. Feed said: ${raw}`
      )
    }

    // A feed still enforcing exact owner-set equality, which is a different rule from the one above and
    // must not borrow its wording. It refuses ANY change to the owner set, so an addition is rejected by
    // this same message — telling that user to "restore a missing key" describes the opposite of what
    // they did and sends them to look for a key nothing is missing.
    if (lower.includes('owner is immutable')) {
      return (
        `This feed does not allow the owner of a ${noun} to change on a replace. "${ownerField}" must be ` +
        `exactly what the feed already stores — no additions, no removals, no substitutions (names may ` +
        `differ; keys may not). Feed said: ${raw}`
      )
    }

    // A replace that adds an owner who did not sign. Nobody can be attributed without consenting.
    if (lower.includes('new owner must sign')) {
      return (
        `This ${noun} adds an owner that has not signed it. Every key added to "${ownerField}" must ` +
        `itself sign the document in the "${ownerRole}" role, which proves the key exists and agrees ` +
        `to be listed. Feed said: ${raw}`
      )
    }

    // Wrong wallet trying to overwrite someone else's document.
    if (
      err.status === 401 ||
      err.status === 403 ||
      lower.includes('signature') ||
      lower.includes('unauthorized') ||
      lower.includes('forbidden')
    ) {
      const generic =
        intent === 'update'
          ? `This ${noun} was published by a different wallet. Connect that wallet to update it, or publish under a new id.`
          : `Signing failed: the feed rejected your signature. Make sure the connected wallet matches the ${signerField} declared in the document.`

      // Keep the feed's sentence unless this copy already paraphrases the whole of it. The bare
      // not-an-owner refusal IS the wrong-wallet case, so repeating it adds noise; every other refusal
      // reaching here is one this mapping does not model — a reworded rule, or a new one — and the
      // server's words are then the only actionable thing available.
      //
      // The comparison is exact, not `includes`. The feed builds detailed refusals by suffixing this same
      // sentence (`...: an owner key signed with a non-owner role (...)`), so a substring test treats a
      // reworded *detailed* refusal as already paraphrased and drops the very detail that makes it
      // actionable — reintroducing the wrong-wallet advice this whole change exists to remove. Matching
      // the bare sentence alone means any added detail, in any wording, survives.
      const alreadyParaphrased = normalizeFeedReason(lower) === PLAIN_NOT_OWNER_REASON
      return !raw || alreadyParaphrased ? generic : `${generic} Feed said: ${raw}`
    }

    // Duplicate primary/unique key from Postgres (safety net — the
    // pre-flight check in the publish handler usually intercepts the id case).
    // Auto-overwrite preflight is id-based only, so a slug-only collision
    // can't be overwritten by re-uploading — guide the user to change the slug.
    if (
      lower.includes('duplicate key') ||
      lower.includes('unique constraint') ||
      lower.includes('sqlstate 23505')
    ) {
      if (lower.includes('slug')) {
        return `A ${noun} with this slug already exists on the feed. Choose a different slug and try again.`
      }
      return `A ${noun} with this id already exists on the feed. Upload again to overwrite it (you must sign with the wallet that originally published it), or change the id.`
    }

    if (err.status === 404 && intent === 'update') {
      return `The ${noun} you tried to update is no longer on the feed.`
    }

    // Generic feed message but stripped of leading "store: insert …" noise.
    return raw.replace(/^store:\s*\w+\s*\w+:\s*/i, '').trim() || `Feed rejected the ${noun}.`
  }

  if (err instanceof Error) {
    return err.message
  }
  return `Unknown error while ${intent === 'update' ? 'updating' : 'publishing'} the ${noun}.`
}

/**
 * POST /api/v1/playlists
 * Create a new playlist with signature-based authentication
 */
export async function publishPlaylist(playlist: Playlist): Promise<Playlist> {
  const response = await fetch(`${FEED_BASE_URL}/api/v1/playlists`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(playlist),
  })

  if (!response.ok) {
    const error = await response.json().catch(() => ({ 
      error: 'unknown', 
      message: response.statusText 
    }))
    throw new FeedAPIError(
      error.message || 'Failed to publish playlist',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * POST /api/v1/channels
 * Create a new channel with signature-based authentication
 */
export async function publishChannel(channel: Channel): Promise<Channel> {
  const response = await fetch(`${FEED_BASE_URL}/api/v1/channels`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(channel),
  })

  if (!response.ok) {
    const error = await response.json().catch(() => ({ 
      error: 'unknown', 
      message: response.statusText 
    }))
    throw new FeedAPIError(
      error.message || 'Failed to publish channel',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * POST /api/v1/playlists or /api/v1/channels with a body that is sent **byte for byte**.
 *
 * For a document that already carries its owner's signatures (issue #20, `priorSignatures.ts`). The
 * create routes are open: the feed verifies the signatures inside the body and does not care who
 * delivers it, so no wallet takes part. The text is deliberately not re-serialized. The signatures cover
 * the JCS form of exactly what the signer's tooling emitted, and a `JSON.parse` → `JSON.stringify` round
 * trip is not guaranteed to preserve it (numbers beyond double precision, duplicate keys).
 *
 * Create only. A replace needs an `authorization` intent signed by a stored owner, which a courier that
 * does not hold the owner's key cannot produce.
 */
export async function publishSignedDocument(
  kind: 'playlist' | 'channel',
  bodyText: string
): Promise<Playlist | Channel> {
  const path = kind === 'playlist' ? 'playlists' : 'channels'
  const response = await fetch(`${FEED_BASE_URL}/api/v1/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: bodyText,
  })

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || `Failed to publish ${kind}`,
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * GET /api/v1/playlists/{id}
 * Fetch a playlist by UUID or slug
 */
export async function getPlaylist(idOrSlug: string): Promise<Playlist> {
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/playlists/${encodeURIComponent(idOrSlug)}`
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({ 
      error: 'not_found', 
      message: 'Playlist not found' 
    }))
    throw new FeedAPIError(
      error.message || 'Failed to fetch playlist',
      response.status,
      error.error
    )
  }

  return response.json()
}

export interface FeedListResponse<T> {
  items: T[]
  hasMore: boolean
  cursor?: string
}

/**
 * GET /api/v1/playlists — paginated list ordered by created_at.
 *
 * `curator` filters to playlists whose signed `curators[]` contains exactly this key. The feed matches
 * the declared attribution, not the derived owner set: a playlist that declares no `curators` never
 * matches even if this key signed it as `curator`, and the match is case-sensitive. The feed rejects
 * `curator` combined with `channel` / `playlist-group` (400), which this client does not expose.
 */
export async function listPlaylists(params: {
  limit?: number
  cursor?: string
  sort?: 'asc' | 'desc'
  curator?: string
}): Promise<FeedListResponse<Playlist>> {
  const sp = new URLSearchParams()
  if (params.limit != null) sp.set('limit', String(params.limit))
  if (params.cursor) sp.set('cursor', params.cursor)
  if (params.sort) sp.set('sort', params.sort)
  if (params.curator) sp.set('curator', params.curator)
  const q = sp.toString()
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/playlists${q ? `?${q}` : ''}`
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || 'Failed to list playlists',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * GET /api/v1/channels/{id}
 */
export async function getChannel(idOrSlug: string): Promise<Channel> {
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/channels/${encodeURIComponent(idOrSlug)}`
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'not_found',
      message: 'Channel not found',
    }))
    throw new FeedAPIError(
      error.message || 'Failed to fetch channel',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * GET /api/v1/channels — paginated list ordered by created_at (requires extensions).
 *
 * `publisher` filters on the declared `publisher.key` (the channel owner); `curator` filters on
 * `curators[].key`, which for channels is attribution only and never authorizes writes. Both match
 * exactly and case-sensitively; when combined, a channel must match both. A channel that declares no
 * `publisher` never matches `publisher`, even though its single `publisher`-role signer owns it.
 */
export async function listChannels(params: {
  limit?: number
  cursor?: string
  sort?: 'asc' | 'desc'
  publisher?: string
  curator?: string
}): Promise<FeedListResponse<Channel>> {
  const sp = new URLSearchParams()
  if (params.limit != null) sp.set('limit', String(params.limit))
  if (params.cursor) sp.set('cursor', params.cursor)
  if (params.sort) sp.set('sort', params.sort)
  if (params.publisher) sp.set('publisher', params.publisher)
  if (params.curator) sp.set('curator', params.curator)
  const q = sp.toString()
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/channels${q ? `?${q}` : ''}`
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || 'Failed to list channels',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * PUT /api/v1/playlists/{id} — full replace, authorized by a signed intent.
 *
 * The feed removed PATCH: there is no partial update, because a signature covers the whole document and
 * a server-side merge would produce bytes nobody signed. Both halves of the envelope are verified
 * independently — the document for what it installs, the intent for who asked and when.
 */
export async function replacePlaylist(
  idOrSlug: string,
  document: Record<string, unknown>,
  authorization: SignedIntent
): Promise<Playlist> {
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/playlists/${encodeURIComponent(idOrSlug)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document, authorization }),
    }
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || 'Failed to replace playlist',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * PUT /api/v1/channels/{id} — full replace, authorized by a signed intent (see replacePlaylist).
 */
export async function replaceChannel(
  idOrSlug: string,
  document: Record<string, unknown>,
  authorization: SignedIntent
): Promise<Channel> {
  const response = await fetch(
    `${FEED_BASE_URL}/api/v1/channels/${encodeURIComponent(idOrSlug)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document, authorization }),
    }
  )

  if (!response.ok) {
    const error = await response.json().catch(() => ({
      error: 'unknown',
      message: response.statusText,
    }))
    throw new FeedAPIError(
      error.message || 'Failed to replace channel',
      response.status,
      error.error
    )
  }

  return response.json()
}

/**
 * Check if an IPv4 address (as 4 bytes) is in a private/loopback range (RFC1918, RFC3927, loopback).
 * Returns true if the address should be blocked.
 */
function isPrivateOrLoopbackIPv4(bytes: number[]): boolean {
  if (bytes.length !== 4) return false
  
  // 127.0.0.0/8 - loopback
  if (bytes[0] === 127) return true
  
  // 10.0.0.0/8 - private
  if (bytes[0] === 10) return true
  
  // 172.16.0.0/12 - private (172.16.0.0 through 172.31.255.255)
  if (bytes[0] === 172 && bytes[1] >= 16 && bytes[1] <= 31) return true
  
  // 192.168.0.0/16 - private
  if (bytes[0] === 192 && bytes[1] === 168) return true
  
  // 169.254.0.0/16 - link-local
  if (bytes[0] === 169 && bytes[1] === 254) return true
  
  // 0.0.0.0/8 - current network (should not route)
  if (bytes[0] === 0) return true
  
  return false
}

/**
 * Parse an IPv4 address string into bytes. Returns null if invalid.
 * Handles decimal notation only (not octal, hex, or other obfuscations).
 */
function parseIPv4(hostname: string): number[] | null {
  const parts = hostname.split('.')
  if (parts.length !== 4) return null
  
  const bytes: number[] = []
  for (const part of parts) {
    // Reject empty parts or non-numeric
    if (part === '' || !/^\d+$/.test(part)) return null
    
    const num = parseInt(part, 10)
    // Reject out of range or leading zeros (which could be octal interpretation)
    if (num > 255 || (part.length > 1 && part[0] === '0')) return null
    
    bytes.push(num)
  }
  
  return bytes
}

/**
 * Check if hostname is a private/loopback IPv6 address.
 * Returns true if the address should be blocked.
 * 
 * Note: This is a pattern-based check, not full RFC parsing. It catches common private/loopback forms.
 */
function isPrivateOrLoopbackIPv6(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  
  // ::1 - loopback (short form)
  if (lower === '::1') return true
  
  // Loopback expanded forms
  if (lower === '0:0:0:0:0:0:0:1' || lower.includes('::0:1') || lower.includes('::ffff:127.')) return true
  
  // :: - unspecified address
  if (lower === '::' || lower === '0:0:0:0:0:0:0:0') return true
  
  // fe80::/10 - link-local
  if (lower.startsWith('fe80:') || lower.startsWith('fe8') || lower.startsWith('fe9') || 
      lower.startsWith('fea') || lower.startsWith('feb')) return true
  
  // fc00::/7 - unique local addresses (fc00-fdff)
  if (lower.startsWith('fc0') || lower.startsWith('fc') || lower.startsWith('fd')) return true
  
  // Common compressed forms of loopback
  if (lower.match(/^0*:0*:0*:0*:0*:0*:0*:1$/)) return true
  
  // IPv4-mapped and IPv4-compatible IPv6 addresses
  // - IPv4-mapped: ::ffff:x.x.x.x (or ::ffff:xxxx:xxxx after normalization)
  // - IPv4-compatible (deprecated): ::x.x.x.x (normalizes to ::xxxx:xxxx)
  // Browser URL parser converts both to hex. Examples:
  //   [::ffff:192.168.1.1] → [::ffff:c0a8:101]
  //   [::192.168.1.1] → [::c0a8:101]
  
  // IMPORTANT: Only match addresses that START with :: (not mid-address compressions like 2001:db8::c0a8:101)
  // IPv4-compatible and IPv4-mapped addresses have all zeros before the IPv4 portion
  const ipv4InIPv6Match = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (ipv4InIPv6Match) {
    // Convert hex segments back to IPv4 bytes
    const high = parseInt(ipv4InIPv6Match[1], 16)
    const low = parseInt(ipv4InIPv6Match[2], 16)
    const ipv4Bytes = [
      (high >> 8) & 0xff,
      high & 0xff,
      (low >> 8) & 0xff,
      low & 0xff
    ]
    if (isPrivateOrLoopbackIPv4(ipv4Bytes)) {
      return true
    }
  }
  
  return false
}

/** RFC 3986 §3.1 scheme followed by ':' — what makes a URI absolute. */
const ABSOLUTE_URI_SCHEME = /^[a-z][a-z0-9+.-]*:/i

/**
 * Checks on the **raw** string that WHATWG `new URL()` would otherwise paper over. The signed document
 * carries the raw string, not `URL.href`, and the feed parses it with Go's url.Parse — so anything the
 * browser silently repairs (strips tabs/newlines, trims, re-encodes spaces, accepts `\\` as `/`,
 * tolerates `%ZZ`) must be refused here or it passes validation and fails at the feed.
 *
 * RFC 3986 §2.1: '%' must start a two-hex-digit escape. Go rejects bad escapes in path/fragment; this
 * enforces it in every component (query, opaque `data:`) since RFC 3986 forbids a bare '%' anywhere.
 */
function rawUriSyntaxError(uri: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(uri)) return 'URI must not contain spaces or control characters'
  if (uri.includes('\\')) return 'URI must not contain backslashes'
  if (/%(?![0-9a-f]{2})/i.test(uri)) return 'URI contains a malformed percent-escape (expected %XX hex)'
  return null
}

/**
 * Validate a playlist item `source` (also suitable for `ref`) against DP-1 core.
 *
 * The core schema (`core/v1.1.0/schemas/playlist.json`) types `source` as `format: uri` with no scheme
 * allow-list, and dp1-go asserts that format as "parses and is absolute". Spec §8 names HTTP(S), IPFS,
 * and offline `file://` transports, and provenance examples use Arweave/`eth://`, so any scheme is legal.
 * The feed never fetches `source` — players do — so there is no SSRF surface here and no private-host
 * check. Whitespace/control characters and malformed `%` escapes are rejected because RFC 3986 forbids
 * them and `new URL()` would otherwise accept or silently re-encode them into a different signed string.
 *
 * One deliberate publisher-policy narrowing beyond the spec: `javascript:` is rejected. It is never
 * artwork, and players that load `source` in a webview would execute it in the page's own origin
 * (unlike `data:`/`https:` HTML, which runs as a document of its own). Keep any further scheme bans
 * equally justified — the spec's position is "any absolute URI".
 */
export function validateItemSourceURI(uri: string): { valid: boolean; reason?: string } {
  if (!ABSOLUTE_URI_SCHEME.test(uri)) {
    return { valid: false, reason: 'Must be an absolute URI with a scheme (e.g. https://, ipfs://, ar://)' }
  }
  if (/^javascript:/i.test(uri)) {
    return { valid: false, reason: 'javascript: URIs are not allowed' }
  }
  const syntaxError = rawUriSyntaxError(uri)
  if (syntaxError) return { valid: false, reason: syntaxError }
  try {
    new URL(uri)
  } catch {
    return { valid: false, reason: 'Invalid URI format' }
  }
  return { valid: true }
}

/**
 * Validate a channel/group `playlists[]` entry: a URL the **feed server fetches** at ingest.
 *
 * Mirrors dp1-feed-v2 `internal/fetcher` (`validateFetchURL` + dial guard): http(s) only, a host, no
 * embedded credentials, no private/loopback destinations. Syntax is checked on the raw string (see
 * `rawUriSyntaxError`) because that string, not the WHATWG-normalized one, is what gets signed.
 * `ipfs://` and other schemes are rejected because the feed would reject them at publish time.
 * Production additionally narrows to https:// as publisher policy; dev + `VITE_DEBUG_MODE=true` allows
 * http:// and private hosts for local feeds.
 */
export function validatePlaylistURI(uri: string): { valid: boolean; reason?: string } {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return { valid: false, reason: 'Invalid URI format' }
  }

  const debug = isDebugMode()
  const schemeOk = url.protocol === 'https:' || (debug && url.protocol === 'http:')
  if (!schemeOk) {
    return {
      valid: false,
      reason: debug
        ? 'Only http:// and https:// URIs are allowed (debug mode)'
        : 'Only https:// URIs are allowed',
    }
  }
  // Authority form on the raw string: WHATWG normalizes `https:/p.json` to `https://p.json/`, but the
  // signed string has no authority to Go, and the feed fetcher refuses a URL with no host.
  if (!/^https?:\/\/[^/?#]/i.test(uri)) {
    return { valid: false, reason: 'Must be an http(s):// URL with a host' }
  }
  const syntaxError = rawUriSyntaxError(uri)
  if (syntaxError) return { valid: false, reason: syntaxError }
  // Any '@' in the raw authority is userinfo to Go (even empty: `https://@host`), which the feed fetcher
  // refuses; WHATWG drops an empty userinfo, so `url.username`/`password` would miss it.
  const authority = uri.slice(uri.indexOf('//') + 2).split(/[/?#]/, 1)[0]
  if (authority.includes('@')) {
    return { valid: false, reason: 'URI must not embed credentials' }
  }
  // Dev + VITE_DEBUG_MODE: local feeds on private/loopback hosts are the point of the escape hatch.
  if (debug) return { valid: true }

  // Block localhost by name
  let hostname = url.hostname.toLowerCase()
  if (hostname === 'localhost') {
    return { valid: false, reason: 'Private/local URIs are not allowed' }
  }

  // IPv6 literals may have brackets in some environments; strip them
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1)
  }

  // Check if hostname is an IPv6 literal (contains colons)
  if (hostname.includes(':')) {
    if (isPrivateOrLoopbackIPv6(hostname)) {
      return { valid: false, reason: 'Private/local URIs are not allowed' }
    }
    return { valid: true }
  }

  // Check if hostname is an IPv4 address
  const ipv4Bytes = parseIPv4(hostname)
  if (ipv4Bytes) {
    if (isPrivateOrLoopbackIPv4(ipv4Bytes)) {
      return { valid: false, reason: 'Private/local URIs are not allowed' }
    }
    return { valid: true }
  }

  // If it looks like an IPv4 address (4 dot-separated parts) but failed to parse,
  // reject it as potentially malformed or obfuscated
  const parts = hostname.split('.')
  if (parts.length === 4 && parts.every(p => /^\d+$/.test(p))) {
    return { valid: false, reason: 'Malformed or obfuscated IP address' }
  }

  // Hostname is a domain name; allow it (browser DNS will resolve, but we can't block all possible resolutions here)
  return { valid: true }
}
