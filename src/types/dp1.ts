/**
 * DP-1 document types, from dp1-js. The publisher handles documents that are still being written
 * or were just pasted in, so the members it has not filled or checked yet are loosened here; the
 * schema check before signing (`lib/dp1Schema.ts`) is what enforces the protocol.
 */

import type {
  Channel as DP1Channel,
  ChannelSignature,
  DP1Playlist,
  DP1PlaylistItem,
  Entity,
  Defaults,
} from 'dp1-js'

export type {
  Biography,
  DisplayPrefs,
  DynamicQuery,
  Entity,
  LicenseMode,
  Link,
  LinkType,
  Note,
  ProvenanceBlock,
  ReproBlock,
  ResponseMapping,
  Satellite,
  SignatureAlg as SignatureAlgorithm,
  Thumbnail,
} from 'dp1-js'

/** Includes the channel-only `publisher` role. */
export type Signature = ChannelSignature
export type SignatureRole = ChannelSignature['role']

export type PlaylistDefaults = Defaults

/** `inlineManifest` stays an open object: it is signed verbatim and never reshaped here. */
export type PlaylistItem = Omit<DP1PlaylistItem, 'inlineManifest'> & {
  inlineManifest?: Record<string, unknown>
  /** Playlists ext §3.6; the dp1-js item type does not declare it yet. */
  refHash?: string
}

export type Playlist = Omit<DP1Playlist, 'dpVersion' | 'items' | 'signatures'> & {
  dpVersion: string
  items: PlaylistItem[]
  signatures?: Signature[]
}

export type Channel = Omit<
  DP1Channel,
  'id' | 'slug' | 'created' | 'version' | 'signatures'
> & {
  id?: string
  slug?: string
  created?: string
  version: string
  signatures?: Signature[]
}

// Form data types (before transformation to DP-1 format)
export interface PlaylistFormData {
  title: string
  slug?: string
  summary?: string
  coverImage?: string
  curators: Entity[]
  defaults?: PlaylistDefaults
  items: PlaylistItem[]
}

export interface ChannelFormData {
  title: string
  slug?: string
  version: string
  summary?: string
  coverImage?: string
  publisher: Entity
  curators?: Entity[]
  playlists: string[] // URIs
}
