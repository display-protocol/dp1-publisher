/**
 * Field-level validation for DP-1 channels — used by both the Form-tab and
 * (now) the JSON-tab create paths in ChannelForm. Lifted out of the component
 * so both paths share one source of truth and the rules are independently
 * testable.
 */

import type { Channel } from '@/types/dp1'
import { validatePlaylistUriList } from '@/lib/playlistUriListValidation'

export interface ChannelValidationError {
  field: string
  message: string
}

/**
 * Validates a channel-shaped value, defensively. Callers include the JSON-tab
 * paths where `parseChannelJson` only checks `title` and `playlists` before
 * casting to `Channel` — so `publisher` / `curators` can be any shape coming
 * through the JSON boundary (object instead of array, null entries,
 * non-string fields, etc.). The validator never throws on shape; instead,
 * shape errors are surfaced as validation messages alongside field errors.
 */
export function validateChannelFields(
  channel: Partial<Channel>
): ChannelValidationError[] {
  const errors: ChannelValidationError[] = []

  // Only what the channels schema cannot say: the publisher's own rules, and shapes the
  // canonicalizer would crash on or silently rewrite before dp1Schema.ts could see them.
  if (typeof channel.title !== 'string' || channel.title.trim().length === 0) {
    errors.push({ field: 'title', message: 'Title is required' })
  }

  for (const [field, label] of [
    ['slug', 'Slug'],
    ['summary', 'Summary'],
    ['coverImage', 'Cover image'],
  ] as const) {
    const value: unknown = channel[field]
    if (value !== undefined && value !== null && typeof value !== 'string') {
      errors.push({ field, message: `${label} must be a string` })
    }
  }

  // Playlists — the feed fetches these, so the URI policy is narrower than `format: uri`.
  errors.push(...validatePlaylistUriList(channel.playlists))

  // Publisher
  if (channel.publisher !== undefined && channel.publisher !== null) {
    if (typeof channel.publisher !== 'object' || Array.isArray(channel.publisher)) {
      errors.push({ field: 'publisher', message: 'Publisher must be an object' })
    } else {
      const p = channel.publisher as { name?: unknown }
      // The schema lets a name be empty; a channel published from here names its publisher.
      if (typeof p.name !== 'string' || p.name.trim().length === 0) {
        errors.push({ field: 'publisher.name', message: 'Publisher name is required' })
      }
    }
  }

  // Curators
  if (channel.curators !== undefined && channel.curators !== null) {
    if (!Array.isArray(channel.curators)) {
      errors.push({ field: 'curators', message: 'Curators must be an array' })
    } else {
      channel.curators.forEach((curator, index) => {
        if (!curator || typeof curator !== 'object' || Array.isArray(curator)) {
          errors.push({
            field: `curators[${index}]`,
            message: `Curator ${index + 1} must be an object`,
          })
          return
        }
        const { name } = curator as { name?: unknown }
        if (name !== undefined && name !== null && typeof name !== 'string') {
          errors.push({
            field: `curators[${index}].name`,
            message: `Curator ${index + 1} name must be a string`,
          })
        }
      })
    }
  }

  return errors
}
