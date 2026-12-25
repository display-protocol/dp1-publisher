/**
 * Helpers that ensure the connected wallet's DID is *declared as a signer*
 * on a document before signing — i.e., the role-tagged signature has a
 * matching declared signer in the published payload.
 *
 * Without these, the feed rejects with "no valid curator signature found"
 * (playlists, playlist groups) or the publisher equivalent (channels) because
 * it cannot match the on-the-wire signature to a declared identity.
 */

import { entityWire } from '@/lib/dp1EntityWire'
import type { Channel, Entity, Playlist } from '@/types/dp1'

export interface CuratorEnsureResult {
  playlist: Playlist
  /** True when the wallet DID was newly added to `curators[]`. */
  injected: boolean
  /** Pre-existing curator count (0 if `curators` was missing). */
  previousCount: number
}

/**
 * Append the connected wallet's DID to `playlist.curators[]` if not already present.
 *
 * Handles all three failure modes the feed treats identically:
 * - `curators` missing → create `[{ key: walletDID }]`
 * - `curators` empty → append wallet
 * - `curators` non-empty, wallet absent (e.g., a `did:key` curator left over
 *   from `dp1-cli` signing) → append the wallet alongside the existing entries
 *
 * No-op when the wallet is already declared (idempotent on re-imports).
 */
/** The form's untouched "Add curator" row: an object in which nothing is filled in. */
function isEmptyRow(c: unknown): boolean {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false
  return Object.values(c).every((v) => v === undefined || v === null || v === '')
}

/**
 * Channel `curators[]` without the form's untouched rows, each entry as declared ([entityWire]).
 * Nothing else is removed or rewritten: an entry that is not a valid Entity is refused by validation.
 */
export function normalizeChannelCurators(channel: Channel): Channel {
  if (!Array.isArray(channel.curators)) return channel
  return {
    ...channel,
    curators: channel.curators.filter((c) => !isEmptyRow(c)).map(entityWire),
  }
}

export function ensurePlaylistWalletCurator(
  playlist: Playlist,
  walletDID: string,
  walletName?: string
): CuratorEnsureResult {
  const named = (walletName ?? '').trim()
  // Declared entries are kept as written, so the schema check sees (and refuses) a bad one instead
  // of it vanishing here. A `curators` that is not a list is left alone for the same reason.
  const declared: unknown = playlist.curators
  if (declared !== undefined && declared !== null && !Array.isArray(declared)) {
    return { playlist, injected: false, previousCount: 0 }
  }
  const curators = ((declared ?? []) as Entity[]).filter((c) => !isEmptyRow(c)).map(entityWire)

  const previousCount = curators.length
  const alreadyDeclared = curators.some((c) => c?.key === walletDID)

  if (alreadyDeclared) {
    // A typed attribution name fills an empty name on the wallet's own entry;
    // it never overwrites a name the document already declares.
    return {
      playlist: {
        ...playlist,
        curators: named
          ? curators.map((c) => (c?.key === walletDID && !c.name ? { ...c, name: named } : c))
          : curators,
      },
      injected: false,
      previousCount,
    }
  }

  return {
    playlist: { ...playlist, curators: [...curators, { name: named, key: walletDID, url: '' }] },
    injected: true,
    previousCount,
  }
}

/** The document without the form's untouched curator rows, which say nothing. */
export function withoutEmptyCuratorRows(playlist: Playlist): Playlist {
  if (!Array.isArray(playlist.curators)) return playlist
  return { ...playlist, curators: playlist.curators.filter((c) => !isEmptyRow(c)) }
}

export interface PublisherEnsureResult {
  channel: Channel
  /** True when `publisher.key` was changed (added or replaced). */
  updated: boolean
  /** The previous `publisher.key`, if any (so callers can show it in a toast). */
  previousKey?: string
}

/**
 * Ensure `channel.publisher.key` matches the connected wallet's DID.
 *
 * The channel has a single publisher (vs. the playlist's curator array), so
 * the right behavior is *replace the key, preserve the name/url*. That lets
 * a partner channel originally signed under `did:key` (e.g., via `dp1-cli`)
 * be re-signed under the partner's wallet `did:pkh` without hand-editing
 * the publisher fields the partner cares about (name, homepage URL).
 *
 * No-op when the publisher key already matches the wallet.
 */
export function ensureChannelWalletPublisher(
  channel: Channel,
  walletDID: string,
  walletName?: string
): PublisherEnsureResult {
  const named = (walletName ?? '').trim()
  const declared: unknown = channel.publisher
  // A publisher that is not an object is left as written for validation to refuse: replacing it
  // with the wallet's entry would drop what the document said.
  if (declared !== undefined && declared !== null && (typeof declared !== 'object' || Array.isArray(declared))) {
    return { channel, updated: false }
  }
  const publisher = (declared ?? {}) as Entity
  const previousKey = typeof publisher.key === 'string' ? publisher.key : undefined
  // A name is filled only when the document states none.
  const unnamed =
    publisher.name === undefined || (typeof publisher.name === 'string' && !publisher.name.trim())

  if (previousKey === walletDID && !(named && unnamed)) {
    return { channel, updated: false, previousKey }
  }
  return {
    channel: {
      ...channel,
      publisher: { ...publisher, name: unnamed ? named : publisher.name, key: walletDID },
    },
    updated: previousKey !== walletDID,
    previousKey,
  }
}
