/**
 * Tests for playlist sign payload builder
 * Ensures correct omitempty behavior matching dp1-feed-v2
 */

import { describe, it, expect } from 'vitest'
import { playlistUnsignedPayloadForSigning } from '@/lib/playlistSignPayload'
import { minimalPlaylist, playlistWithMetadata } from '@/test/fixtures/playlist'
import type { Playlist } from '@/types/dp1'

describe('playlistUnsignedPayloadForSigning', () => {
  it('should include all required fields', () => {
    const payload = playlistUnsignedPayloadForSigning(minimalPlaylist)
    expect(payload).toHaveProperty('dpVersion')
    expect(payload).toHaveProperty('title')
    expect(payload).toHaveProperty('items')
  })

  // The invariant: nothing the document says is removed before signing. What cannot be
  // published is refused by the schema check or the feed, never dropped here.
  it('keeps every member at every level, spec or unknown', () => {
    const entity = {
      name: 'A',
      key: 'did:key:z',
      alias: 'B',
      ref: 'https://example.com/p.json',
      id: '77777777-7777-4777-8777-777777777777',
      slug: 'a',
      xEntity: 1,
    }
    const document = {
      ...minimalPlaylist,
      id: 'abcd1234-5678-90ab-cdef-1234567890ab',
      slug: 'kept',
      'x-top': { deep: [1] },
      curators: [entity],
      note: { text: 't', author: entity, x: 1 },
      defaults: { license: 'open', x: 1, display: { scaling: 'fit', x: 1 } },
      links: [{ type: 'article', url: 'https://e.com', x: 1, authors: [entity] }],
      satellites: [{ playlist: 'https://f/p/1', kind: 'burn', title: '', x: 1 }],
      dynamicQuery: { profile: 'p', endpoint: 'https://e.com', x: 1, responseMapping: { x: 1 } },
      items: [
        {
          source: 'https://example.com/a',
          refHash: '',
          x: 1,
          renditions: [{ uri: 'https://example.com/a.m3u8', mediaType: 'application/x-mpegurl' }],
          display: { x: 1, interaction: { x: 1, mouse: { click: true, x: 1 } } },
          repro: { engineVersion: {}, seed: '', tolerance: 3, frameHash: { x: 1 } },
          provenance: {
            x: 1,
            contract: { x: 1 },
            dependencies: [{ chain: '', x: 1 }],
          },
        },
      ],
    }
    expect(playlistUnsignedPayloadForSigning(document as unknown as Playlist)).toEqual({ ...document, signatures: undefined })
  })

  it('preserves items[i].displayAt through the whitelist (playlists-extension §3.5.2)', () => {
    const playlist = {
      ...minimalPlaylist,
      items: [
        { source: 'https://example.com/day1.html', displayAt: '2026-07-21T00:00:00' },
        { source: 'https://example.com/day2.html', displayAt: '2026-07-22T00:00:00Z' },
        { source: 'https://example.com/evergreen.html' },
      ],
    } as unknown as Playlist
    const payload = playlistUnsignedPayloadForSigning(playlist)
    const items = payload.items as Array<Record<string, unknown>>
    expect(items[0].displayAt).toBe('2026-07-21T00:00:00')
    expect(items[1].displayAt).toBe('2026-07-22T00:00:00Z')
    expect(items[2]).not.toHaveProperty('displayAt')
  })

  it('preserves items[i].contentRating and contentReasons (content-rating extension v0.1.0)', () => {
    const playlist = {
      ...minimalPlaylist,
      items: [
        {
          source: 'https://example.com/sextape.mp4',
          contentRating: 'mature',
          contentReasons: ['sexually explicit found footage', 'deepfake'],
        },
        { source: 'https://example.com/plain.html', contentRating: 'general' },
        // A label from a newer extension revision is carried, not dropped:
        // consumers treat what they do not recognise as unrated (dp1 §3.3).
        { source: 'https://example.com/future.html', contentRating: 'teen' },
        { source: 'https://example.com/unrated.html' },
      ],
    } as unknown as Playlist
    const payload = playlistUnsignedPayloadForSigning(playlist)
    const items = payload.items as Array<Record<string, unknown>>
    expect(items[0].contentRating).toBe('mature')
    expect(items[0].contentReasons).toEqual(['sexually explicit found footage', 'deepfake'])
    expect(items[1].contentRating).toBe('general')
    expect(items[1]).not.toHaveProperty('contentReasons')
    expect(items[2].contentRating).toBe('teen')
    expect(items[3]).not.toHaveProperty('contentRating')
  })

  it('preserves items[i].inlineManifest verbatim, including keys we do not model', () => {
    // The §3.6 example from display-protocol/dp1, extended with a block no
    // version of this app knows about. Both must survive: the feed keeps the
    // raw bytes, so anything we drop is a signature mismatch.
    const inlineManifest = {
      refVersion: '0.1.0',
      id: 'ref-9d26ecb3',
      created: '2026-07-28T00:00:00Z',
      locale: 'en',
      metadata: {
        title: 'Pre-Process',
        // A present-but-empty string: a typed re-marshal would drop this, which
        // is exactly why dp1-go refuses to decode the manifest at all.
        artists: [{ name: 'Casey Reas', id: '' }],
        thumbnails: {
          default: { uri: 'https://example.com/art/pre-process-thumb.png', w: 1200, h: 900 },
        },
      },
      i18n: { fr: { title: 'Pré-Process' } },
      somethingNobodyModelsYet: { deep: [1, 2, 3] },
    }
    const playlist = {
      ...minimalPlaylist,
      items: [
        { source: 'https://example.com/art/pre-process.html', inlineManifest },
        { source: 'https://example.com/plain.html' },
      ],
    } as unknown as Playlist
    const payload = playlistUnsignedPayloadForSigning(playlist)
    const items = payload.items as Array<Record<string, unknown>>
    expect(items[0].inlineManifest).toEqual(inlineManifest)
    expect(items[1]).not.toHaveProperty('inlineManifest')
  })

  it('keeps a null or empty inlineManifest (json.RawMessage, not a pointer)', () => {
    // RawMessage implements Unmarshaler, so Go stores the literal bytes `null`
    // — a non-empty slice that omitempty does not drop and that re-marshals as
    // `"inlineManifest":null`. The opposite of the displayAt case above; both
    // were verified against dp1-go v0.6.0.
    const playlist = {
      ...minimalPlaylist,
      items: [
        { source: 'https://example.com/a.html', inlineManifest: null },
        { source: 'https://example.com/b.html', inlineManifest: {} },
      ],
    } as unknown as Playlist
    const payload = playlistUnsignedPayloadForSigning(playlist)
    const items = payload.items as Array<Record<string, unknown>>
    expect(items[0].inlineManifest).toBeNull()
    expect(items[1].inlineManifest).toEqual({})
  })

  it('keeps explicit false flags and an empty keyboard in defaults and items (revocation)', () => {
    const display = { interaction: { keyboard: [], mouse: { click: false, hover: false } } }
    const payload = playlistUnsignedPayloadForSigning({
      ...minimalPlaylist,
      defaults: { display },
      items: [{ source: 'https://example.com/v.m3u8', display }],
    } as unknown as Playlist)
    const items = payload.items as Array<{ display: unknown }>
    expect(items[0].display).toEqual(display)
    expect((payload.defaults as { display: unknown }).display).toEqual(display)
  })

  // Slug defaulting — the review-and-sign paste path never runs the form's
  // generateSlug, so the payload builder must default it the way the channel
  // and playlist-group builders do (else pasted playlists publish slug-less).
  it('generates a collision-resistant slug from title + id when none is provided', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      id: 'abcd1234-5678-90ab-cdef-1234567890ab',
      title: 'Living Code',
    }
    delete (playlist as { slug?: string }).slug
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload.slug).toBe('living-code-abcd1234')
  })

  it('preserves (and slugifies) an author-provided slug — idempotent, so edits keep their URL', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      id: 'abcd1234-5678-90ab-cdef-1234567890ab',
      slug: 'living-code-abcd1234',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload.slug).toBe('living-code-abcd1234')
  })

  it('falls back to a title-only slug when there is no id yet (no trailing hyphen)', () => {
    // minimalPlaylist has no id — the slug must not be "test-playlist-".
    const payload = playlistUnsignedPayloadForSigning(minimalPlaylist)
    expect(payload.slug).toBe('test-playlist')
  })

  it('should strip signatures array', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      signatures: [
        {
          alg: 'eip191',
          kid: 'did:pkh:eip155:1:0x1234',
          ts: '2024-01-01T00:00:00Z',
          payload_hash: 'sha256:test',
          role: 'curator',
          sig: 'test-sig',
        },
      ],
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload).not.toHaveProperty('signatures')
  })

  it('should omit empty summary', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      summary: '',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload).not.toHaveProperty('summary')
  })

  it('should omit whitespace-only summary', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      summary: '   ',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload).not.toHaveProperty('summary')
  })

  it('should include non-empty summary', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      summary: 'Test summary',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload.summary).toBe('Test summary')
  })

  it('should omit empty coverImage', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      coverImage: '',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload).not.toHaveProperty('coverImage')
  })

  it('should include non-empty coverImage', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      coverImage: 'https://example.com/cover.jpg',
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload.coverImage).toBe('https://example.com/cover.jpg')
  })

  it('should omit empty curators array', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      curators: [],
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    expect(payload).not.toHaveProperty('curators')
  })

  it('should omit undefined curators', () => {
    const payload = playlistUnsignedPayloadForSigning(minimalPlaylist)
    expect(payload).not.toHaveProperty('curators')
  })

  it('should include non-empty curators with entity wire format', () => {
    const payload = playlistUnsignedPayloadForSigning(playlistWithMetadata)
    expect(payload.curators).toBeDefined()
    expect(Array.isArray(payload.curators)).toBe(true)
    const curators = payload.curators as Array<{ name: string; key: string; url?: string }>
    expect(curators[0]).toHaveProperty('name')
    expect(curators[0]).toHaveProperty('key')
    // url should be omitted if empty in entityWire
  })

  it('should apply entityWire to each curator', () => {
    const playlist: Playlist = {
      ...minimalPlaylist,
      curators: [
        { name: 'Alice', key: 'did:pkh:eip155:1:0xaaa', url: 'https://alice.com' },
        { name: 'Bob', key: 'did:pkh:eip155:1:0xbbb', url: '' },
      ],
    }
    const payload = playlistUnsignedPayloadForSigning(playlist)
    const curators = payload.curators as Array<{ name: string; key: string; url?: string }>
    expect(curators[0].url).toBe('https://alice.com')
    expect(curators[1]).not.toHaveProperty('url')
  })

  it('should produce JSON-serializable output', () => {
    const payload = playlistUnsignedPayloadForSigning(playlistWithMetadata)
    expect(() => JSON.stringify(payload)).not.toThrow()
  })

  it('should handle full metadata playlist', () => {
    const payload = playlistUnsignedPayloadForSigning(playlistWithMetadata)
    expect(payload.dpVersion).toBe('1.1.0')
    expect(payload.title).toBe('Featured Collection')
    expect(payload.summary).toBe('A curated collection of digital art')
    expect(payload.coverImage).toBe('https://example.com/cover.jpg')
    expect(Array.isArray(payload.items)).toBe(true)
  })

  it('should create isolated copy (no mutation)', () => {
    const original = { ...playlistWithMetadata }
    const payload = playlistUnsignedPayloadForSigning(original)
    payload.title = 'Modified'
    expect(original.title).toBe('Featured Collection')
  })
})
