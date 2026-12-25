/**
 * Build the JSON object the feed hashes for playlist (curator) signatures.
 *
 * The feed (https://github.com/display-protocol/dp1-feed-v2) verifies over the
 * bytes it is sent and stores them unchanged, so the shape produced here is
 * what gets published.
 *
 * Invariant: nothing the document says is removed here. There is deliberately
 * no list of known members. Such lists once signed away `displayAt`,
 * `inlineManifest`, `contentRating`, `renditions` and Entity `alias`/`ref`/
 * `slug`, each without a word to the signer. What cannot be published is
 * refused by someone who can say so: the DP-1 schema check (`dp1Schema.ts`)
 * before the wallet prompt, and the feed, which answers a member it does not
 * declare with a 400 naming it (dp1-feed-v2 `api/openapi.yaml`).
 *
 * The only omissions are blank values the composition form emits for untouched
 * inputs: an empty `curators` / `links` / `satellites` list, a blank `summary`
 * or `coverImage`, and a curator's blank `key` / `url` ([entityWire]). The forms
 * drop their own untouched curator rows before the document gets here.
 */

import { entityWire } from '@/lib/dp1EntityWire'
import { stripSignatureFields } from '@/lib/signing'
import { generateSlug } from '@/lib/utils'
import type { Entity, Playlist } from '@/types/dp1'

/**
 * Plain object to pass to signDocument() for playlists (no top-level signatures).
 */
export function playlistUnsignedPayloadForSigning(p: Playlist): Record<string, unknown> {
  const stripped = stripSignatureFields(p as object) as Record<string, unknown>
  const out = JSON.parse(JSON.stringify(stripped)) as Record<string, unknown>

  if (Array.isArray(out.curators)) {
    out.curators = (out.curators as Entity[]).map(entityWire)
  }
  for (const key of ['curators', 'links', 'satellites'] as const) {
    const v = out[key]
    if (Array.isArray(v) && v.length === 0) delete out[key]
  }
  for (const key of ['summary', 'coverImage'] as const) {
    const v = out[key]
    if (typeof v === 'string' && v.trim() === '') delete out[key]
  }

  // Default the slug: the composition form runs generateSlug itself, but the
  // review-and-sign paste path does not, and the feed's slug namespace is
  // global. Idempotent for a document that already carries a slug.
  const titleForSlug = typeof out.title === 'string' ? out.title : ''
  const idForSlug = typeof out.id === 'string' ? out.id : ''
  const existingSlug = typeof out.slug === 'string' ? out.slug : undefined
  out.slug = generateSlug(titleForSlug, idForSlug, existingSlug)

  return out
}
