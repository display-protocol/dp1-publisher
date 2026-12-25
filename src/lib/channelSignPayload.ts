/**
 * Build the unsigned channel JSON the feed hashes for publisher signatures.
 * The feed verifies over and stores the bytes we send; the slug follows the feed's makeSlug.
 */

import { entityWire } from '@/lib/dp1EntityWire'
import { stripSignatureFields } from '@/lib/signing'
import { generateChannelSlug } from '@/lib/utils'
import type { Channel } from '@/types/dp1'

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
  // blank values from untouched form inputs are left out.
  const doc: Record<string, unknown> = {
    ...stripSignatureFields(ch),
    playlists: [...ch.playlists],
    id,
    slug,
    version,
    created,
  }

  if (ch.curators && ch.curators.length > 0) doc.curators = ch.curators.map(entityWire)
  else delete doc.curators
  if (ch.publisher) doc.publisher = entityWire(ch.publisher)
  else delete doc.publisher
  for (const key of ['summary', 'coverImage'] as const) {
    const v = ch[key]?.trim()
    if (v) doc[key] = v
    else delete doc[key]
  }

  return doc
}
