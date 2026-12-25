/**
 * Spec fields the signing whitelist used to drop silently (DP-1 conformance
 * audit, R5/R9/R10). Each was lost *before* hashing, so a replace re-signed the
 * stored document without it — `visibility: "unlisted"` most harmfully, since
 * an absent `visibility` means public.
 */

import { describe, it, expect } from 'vitest'
import { playlistUnsignedPayloadForSigning } from '@/lib/playlistSignPayload'
import { channelUnsignedPayloadForSigning } from '@/lib/channelSignPayload'
import { entityWire } from '@/lib/dp1EntityWire'
import {
  playlistExtensionFieldsPresent,
  stripPlaylistExtensionFields,
} from '@/lib/dp1ExtensionPolicy'
import { mergePlaylistForPatch } from '@/lib/dp1Merge'
import { minimalPlaylist } from '@/test/fixtures/playlist'
import type { Playlist } from '@/types/dp1'

const base: Playlist = { ...minimalPlaylist, id: 'a1b2c3d4-0000-4000-8000-000000000001' }

describe('playlist-level extension fields survive the whitelist', () => {
  it('keeps visibility "unlisted" (and "" which also means unlisted)', () => {
    expect(playlistUnsignedPayloadForSigning({ ...base, visibility: 'unlisted' }).visibility).toBe(
      'unlisted'
    )
    expect(playlistUnsignedPayloadForSigning({ ...base, visibility: '' }).visibility).toBe('')
  })


  it('keeps openAt, links and satellites as written', () => {
    const extra = {
      openAt: '2026-11-01T18:00:00Z',
      links: [{ type: 'article', url: 'https://example.com/a', title: 'T', junk: true }],
      satellites: [{ playlist: 'https://feed.example/p/1', kind: 'burn', junk: 1 }],
    }
    const out = playlistUnsignedPayloadForSigning({ ...base, ...extra } as unknown as Playlist)
    expect(out).toMatchObject(extra)
    expect(out.links).toEqual(extra.links)
  })

  it('drops empty links/satellites arrays', () => {
    const out = playlistUnsignedPayloadForSigning({ ...base, links: [], satellites: [] })
    expect(out).not.toHaveProperty('links')
    expect(out).not.toHaveProperty('satellites')
  })
})

describe('nested spec fields survive', () => {
  it('keeps display.imageRendering, note.title/author and items[].refHash', () => {
    const p = {
      ...base,
      items: [
        {
          source: 'https://example.com/a.html',
          ref: 'https://example.com/m.json',
          refHash: 'sha256:abc',
          display: { imageRendering: 'pixelated' },
          note: { text: 'hi', title: 'T', author: { name: 'A', role: 'curator' } },
        },
      ],
    } as unknown as Playlist
    const item = (playlistUnsignedPayloadForSigning(p).items as Record<string, unknown>[])[0]
    expect(item.refHash).toBe('sha256:abc')
    expect(item.display).toEqual({ imageRendering: 'pixelated' })
    expect(item.note).toEqual({
      text: 'hi',
      title: 'T',
      author: { name: 'A', role: 'curator' },
    })
  })

  it('keeps defaults.display.imageRendering', () => {
    const out = playlistUnsignedPayloadForSigning({
      ...base,
      defaults: { display: { imageRendering: 'auto' } },
    })
    expect(out.defaults).toEqual({ display: { imageRendering: 'auto' } })
  })

  it('keeps a string provenance seriesId', () => {
    const p = {
      ...base,
      items: [
        {
          source: 'https://example.com/a',
          provenance: { type: 'seriesRegistry', contract: { seriesId: '123456789012345678901' } },
        },
      ],
    } as unknown as Playlist
    const item = (playlistUnsignedPayloadForSigning(p).items as Record<string, unknown>[])[0]
    expect((item.provenance as { contract: { seriesId: string } }).contract.seriesId).toBe(
      '123456789012345678901'
    )
  })
})

describe('entityWire carries the full Entity', () => {
  it('keeps every member and leaves out only a blank key / url', () => {
    const e = {
      name: 'Ana',
      key: 'did:key:z',
      id: 'ana-1',
      role: 'curator',
      location: 'Berlin',
      addresses: ['0xabc'],
      avatar: { uri: 'https://x/a.png', w: 10 },
      biographies: [{ text: 'bio', sourceUrl: 'https://x/b' }],
      links: [{ type: 'website', url: 'https://ana.example' }],
      url: '',
      extra: 1,
    }
    expect(entityWire(e as unknown as Parameters<typeof entityWire>[0])).toEqual({
      name: 'Ana',
      key: 'did:key:z',
      id: 'ana-1',
      role: 'curator',
      location: 'Berlin',
      addresses: ['0xabc'],
      avatar: { uri: 'https://x/a.png', w: 10 },
      biographies: [{ text: 'bio', sourceUrl: 'https://x/b' }],
      links: [{ type: 'website', url: 'https://ana.example' }],
      extra: 1,
    })
  })

  it('reaches channel curators and publisher', () => {
    const out = channelUnsignedPayloadForSigning({
      id: 'c1',
      created: '2026-01-01T00:00:00Z',
      title: 'Ch',
      version: '1.0.0',
      playlists: ['https://f/p/1'],
      publisher: { name: 'Pub', key: 'did:key:p', location: 'Paris' },
    })
    expect((out.publisher as Record<string, unknown>).location).toBe('Paris')
  })
})

describe('defaults for the new members', () => {

  it('always emits an Entity name, even for a nameless note author', () => {
    expect(entityWire({ role: 'curator' } as unknown as Parameters<typeof entityWire>[0])).toEqual({
      name: '',
      role: 'curator',
    })
  })
})

describe('mergePlaylistForPatch with the new fields', () => {
  it('keeps the stored value when the edit omits it, and takes the edit when it states one', () => {
    const existing: Playlist = { ...base, visibility: 'unlisted' }
    expect(mergePlaylistForPatch(existing, {}).visibility).toBe('unlisted')
    expect(mergePlaylistForPatch(existing, { visibility: 'public' }).visibility).toBe('public')
  })
})

describe('extension policy knows the new fields', () => {
  it('reports them as extension fields a replace would erase', () => {
    const p: Playlist = {
      ...base,
      visibility: 'unlisted',
      openAt: '2026-01-01T00:00:00Z',
      links: [{ type: 'news', url: 'https://x' }],
      satellites: [{ playlist: 'https://f/p/2', kind: 'burn' }],
    }
    expect(playlistExtensionFieldsPresent(p)).toEqual(
      expect.arrayContaining(['visibility', 'openAt', 'links', 'satellites'])
    )
  })

  it('does not flag values that read the same as absent', () => {
    expect(
      playlistExtensionFieldsPresent({
        ...base,
        visibility: 'public',
        summary: ' ',
        coverImage: '',
        curators: [],
        links: [],
        satellites: [],
      })
    ).toEqual([])
  })

  // The signing payload keeps these, so they are present whatever their type.
  it('flags every value the signing payload keeps, blank or wrong-typed', () => {
    const odd = {
      ...base,
      curators: 'x',
      summary: 1,
      coverImage: null,
      dynamicQuery: null,
      note: '',
      openAt: '',
      links: {},
      visibility: null,
      satellites: '',
    } as unknown as Playlist
    expect(playlistExtensionFieldsPresent(odd)).toEqual([
      'curators',
      'summary',
      'coverImage',
      'dynamicQuery',
      'note',
      'openAt',
      'links',
      'visibility',
      'satellites',
    ])
    // Detector and payload agree member by member: nothing reported is omitted, and the reverse.
    const signed = playlistUnsignedPayloadForSigning(odd)
    for (const key of playlistExtensionFieldsPresent(odd)) expect(signed).toHaveProperty(key)
  })

  it('strips them when extensions are off, except a non-public visibility', () => {
    const stripped = stripPlaylistExtensionFields({ ...base, visibility: 'unlisted', openAt: 'x' })
    // Non-public visibility is never stripped (§3.7); preparePublish refuses it instead.
    expect(stripped.visibility).toBe('unlisted')
    expect(stripped).not.toHaveProperty('openAt')
  })
})
