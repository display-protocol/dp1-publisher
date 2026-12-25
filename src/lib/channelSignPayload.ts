/**
 * Build the unsigned channel JSON the feed hashes for publisher signatures.
 * The feed verifies over and stores the bytes we send; the slug follows the feed's makeSlug.
 */

import { entityWire } from '@/lib/dp1EntityWire'
import { stripSignatureFields } from '@/lib/signing'
import { generateChannelSlug } from '@/lib/utils'
import type { Channel, Entity } from '@/types/dp1'

const DEFAULT_CHANNEL_VERSION = '1.0.0'

/**
 * Plain object to pass to signDocument() for channels (no top-level signatures).
 * Slug is derived with the same rules as makeSlug(..., "channel") in https://github.com/display-protocol/dp1-feed-v2.
 */
export function channelUnsignedPayloadForSigning(ch: Channel): Record<string, unknown> {
  const id = ch.id?.trim()
  const created = ch.created?.trim()
  if (!id || !created) {
    throw new Error('Channel id and created are required for signing')
  }
  const version = ch.version?.trim() || DEFAULT_CHANNEL_VERSION
  const slug = generateChannelSlug(ch.title, id, ch.slug)

  // Every member is kept (see playlistSignPayload.ts): only signatures are stripped, and
  // blank values from untouched form inputs are left out. A value of the wrong type is left
  // as written for validation to refuse.
  const doc = JSON.parse(
    JSON.stringify({
      ...stripSignatureFields(ch),
      playlists: ch.playlists,
      id,
      slug,
      version,
      created,
    })
  ) as Record<string, unknown>

  if (Array.isArray(doc.curators)) {
    if (doc.curators.length > 0) doc.curators = (doc.curators as Entity[]).map(entityWire)
    else delete doc.curators
  }
  if (doc.publisher) doc.publisher = entityWire(doc.publisher as Entity)
  for (const key of ['summary', 'coverImage'] as const) {
    const v = doc[key]
    if (typeof v !== 'string') continue
    if (v.trim()) doc[key] = v.trim()
    else delete doc[key]
  }

  return doc
}
