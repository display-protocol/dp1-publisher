/**
 * Tests for the consolidated publish pipeline.
 *
 * The critical invariant in every test:
 *   `wireBody.publisher` deeply equals `signedPayload.publisher` (channel)
 *   `wireBody.curators` deeply equals `signedPayload.curators` (playlist)
 *
 * That parity is the whole point of the consolidation — drift between
 * what gets signed and what gets sent to the feed becomes impossible by
 * construction.
 */

import { describe, it, expect } from 'vitest'
import {
  prepareChannelForPublish,
  preparePlaylistForPublish,
} from '@/lib/preparePublish'
import { stripPlaylistExtensionFields } from '@/lib/dp1ExtensionPolicy'
import type { Channel, Entity, Playlist } from '@/types/dp1'

const WALLET = 'did:pkh:eip155:1:0xabcdef0123456789abcdef0123456789abcdef01'
const DID_KEY = 'did:key:z6MkExampleDidKeyFromDp1Cli'

import type { PrepareResult } from '@/lib/preparePublish'

function ok<T>(r: PrepareResult<T>): asserts r is Extract<PrepareResult<T>, { signedPayload: T }> {
  if ('validationErrors' in r) {
    throw new Error(
      `expected success, got validationErrors: ${r.validationErrors.join('; ')}`
    )
  }
}

// ----------------------------------------------------------------------------
// Playlist
// ----------------------------------------------------------------------------

const basePlaylist: Playlist = {
  dpVersion: '1.1.0',
  id: 'cdcdade6-064b-490e-82d3-2aac27a19e29',
  created: '2026-05-22T00:00:00Z',
  title: 'Season 1',
  items: [{ source: 'https://example.com/v.m3u8' }],
}

describe('preparePlaylistForPublish — create', () => {
  it('injects wallet curator when missing (extensions on) and wire matches signed bytes', () => {
    const r = preparePlaylistForPublish({
      rawDocument: basePlaylist,
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    // signedPayload (typed) retains empty url; signedBytes (canonical) drops it.
    expect(r.signedPayload.curators).toEqual([{ name: '', key: WALLET, url: '' }])
    expect(r.signedBytes.curators).toEqual([{ name: '', key: WALLET }])
    // The critical invariant: what gets POSTed exactly equals what was hashed.
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.toasts.some((t) => /curator/i.test(t.title))).toBe(true)
    // basePlaylist carries no slug, so the auto-slug receipt also fires.
    expect(r.toasts.some((t) => /slug/i.test(t.title))).toBe(true)
  })

  it('appends wallet to existing did:key curators (the regression case)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        curators: [{ name: 'NODE', key: DID_KEY, url: 'https://node.art' }],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedPayload.curators).toEqual([
      { name: 'NODE', key: DID_KEY, url: 'https://node.art' },
      { name: '', key: WALLET, url: '' },
    ])
    // Canonical form drops empty url from the appended wallet entry.
    expect(r.signedBytes.curators).toEqual([
      { name: 'NODE', key: DID_KEY, url: 'https://node.art' },
      { name: '', key: WALLET },
    ])
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('refuses extension fields when extensions are off, rather than dropping them', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        curators: [{ name: 'NODE', key: DID_KEY, url: '' }],
        summary: 'should be stripped',
      },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/extensions are off/)
  })

  it('keeps item displayAt in signed bytes and wire body (extensions on)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          { source: 'https://example.com/day1.html', displayAt: '2026-07-21T00:00:00' },
          { source: 'https://example.com/evergreen.html' },
        ],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    const items = r.signedBytes.items as Array<Record<string, unknown>>
    expect(items[0].displayAt).toBe('2026-07-21T00:00:00')
    expect(items[1]).not.toHaveProperty('displayAt')
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('refuses item displayAt when extensions are off (core-only feed)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [{ source: 'https://example.com/day1.html', displayAt: '2026-07-21T00:00:00' }],
      },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/extensions are off/)
  })

  it('keeps item inlineManifest in signed bytes and wire body (extensions on)', () => {
    const inlineManifest = {
      refVersion: '0.1.0',
      id: 'ref-9d26ecb3',
      created: '2026-07-28T00:00:00Z',
      locale: 'en',
      metadata: { title: 'Pre-Process', artists: [{ name: 'Casey Reas', id: '' }] },
    }
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          { source: 'https://example.com/art/pre-process.html', inlineManifest },
          { source: 'https://example.com/plain.html' },
        ],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    const items = r.signedBytes.items as Array<Record<string, unknown>>
    expect(items[0].inlineManifest).toEqual(inlineManifest)
    expect(items[1]).not.toHaveProperty('inlineManifest')
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('refuses item inlineManifest when extensions are off (core-only feed)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          {
            source: 'https://example.com/art/pre-process.html',
            inlineManifest: {
              refVersion: '0.1.0',
              id: 'ref-9d26ecb3',
              created: '2026-07-28T00:00:00Z',
              locale: 'en',
            },
          },
        ],
      },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/extensions are off/)
  })

  // This is the only place the envelope is checked, deliberately: an inline
  // manifest is never built by the form, it arrives by paste or import and
  // rides through form state untouched, so gating it in the JSON-tab parser
  // left the Form-tab publish path open.
  it('rejects an inlineManifest missing its envelope, naming every gap', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          {
            source: 'https://example.com/a.html',
            inlineManifest: { refVersion: '0.1.0', id: 'ref-9d26ecb3' },
          },
        ],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    expect(r).toHaveProperty('validationErrors')
    expect((r as { validationErrors: string[] }).validationErrors).toEqual([
      "items[0].inlineManifest must have required property 'created'",
      "items[0].inlineManifest must have required property 'locale'",
    ])
  })

  it('rejects a non-object inlineManifest', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          {
            source: 'https://example.com/a.html',
            inlineManifest: 'https://example.com/manifest.json',
          },
        ],
      } as unknown as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    expect((r as { validationErrors: string[] }).validationErrors).toEqual([
      'items[0].inlineManifest must be object',
    ])
  })

  // The check runs on the strip's output, so with extensions off there is
  // nothing left to reject — the document publishes without the manifest
  // rather than failing over bytes we just discarded.
  it('refuses a malformed inlineManifest too when extensions are off', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          { source: 'https://example.com/a.html', inlineManifest: 'not an object' },
        ],
      } as unknown as Playlist,
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/extensions are off/)
  })

  it('keeps item contentRating and contentReasons in signed bytes and wire body, in both modes', () => {
    const raw: Playlist = {
      ...basePlaylist,
      id: '02d60db1-762a-40ba-83e5-0643eff62392',
      created: '2026-09-27T00:00:00Z',
      items: [
        {
          source: 'https://example.com/sextape.mp4',
          contentRating: 'mature',
          contentReasons: ['sexually explicit found footage', 'deepfake'],
        },
      ],
    }
    for (const extensions of ['on', 'off'] as const) {
      const r = preparePlaylistForPublish({ rawDocument: raw, walletDID: WALLET, extensions })
      ok<Playlist>(r)
      const item = (r.signedBytes.items as Array<Record<string, unknown>>)[0]
      expect(item.contentRating).toBe('mature')
      expect(item.contentReasons).toEqual(['sexually explicit found footage', 'deepfake'])
      expect(r.wireBody).toEqual(r.signedBytes)
    }
  })

  it('keeps a stored item label through an edit that changes something else', () => {
    const existing: Playlist = {
      ...basePlaylist,
      id: '02d60db1-762a-40ba-83e5-0643eff62392',
      created: '2026-09-27T00:00:00Z',
      items: [{ source: 'https://example.com/sextape.mp4', contentRating: 'mature' }],
    }
    // The JSON-tab edit path: the pasted document restates the items, as
    // playlistFromJsonImport does, so the label rides in patch.items.
    const r = preparePlaylistForPublish({
      rawDocument: { ...existing, title: 'edited' },
      walletDID: WALLET,
      base: existing,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect((r.signedBytes.items as Array<Record<string, unknown>>)[0].contentRating).toBe('mature')
  })

  it('rejects a malformed content rating before signing (extension rejected fixtures)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [
          { source: 'https://example.com/a.html', contentRating: null },
          { source: 'https://example.com/b.html', contentRating: 'mature', contentReasons: [''] },
        ],
      } as unknown as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    expect('validationErrors' in r).toBe(true)
    if ('validationErrors' in r) {
      expect(r.validationErrors).toHaveLength(2)
      expect(r.validationErrors[0]).toMatch(/items\[0\]\.contentRating must be string/)
      expect(r.validationErrors[1]).toMatch(/items\[1\]\.contentReasons\[0\] must NOT have fewer than 1 characters/)
    }
  })

  it('returns validation errors for missing title', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: '' },
      walletDID: WALLET,
      extensions: 'on',
    })
    expect('validationErrors' in r).toBe(true)
    if ('validationErrors' in r) {
      expect(r.validationErrors[0]).toMatch(/title/i)
    }
  })

  it('defaults dpVersion on create when omitted (JSON import no longer injects it)', () => {
    // No evm contract lacks a chainId, so the v1.2.0 producer rule holds.
    const { dpVersion: _d, ...raw } = basePlaylist
    const r = preparePlaylistForPublish({
      rawDocument: raw as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedPayload.dpVersion).toBe('1.2.0')
    expect(r.signedBytes.dpVersion).toBe('1.2.0')
  })

  it('defaults to 1.1.0 when an evm contract names no network, and never invents one', () => {
    const { dpVersion: _d, ...raw } = basePlaylist
    const legacyItem = {
      source: 'https://example.com/v.m3u8',
      provenance: { type: 'onChain' as const, contract: { chain: 'evm' as const, address: '0x1', tokenId: '1' } },
    }
    const r = preparePlaylistForPublish({
      rawDocument: { ...(raw as Playlist), items: [legacyItem] },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.dpVersion).toBe('1.1.0')
    const contract = (r.signedBytes.items as Array<{ provenance: { contract: Record<string, unknown> } }>)[0]
      .provenance.contract
    expect(contract).not.toHaveProperty('chainId')
  })

  it('refuses to sign a 1.2.0 playlist whose evm contract names no network', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        dpVersion: '1.2.0',
        items: [
          { source: 'https://example.com/a', provenance: { type: 'onChain', contract: { chain: 'evm', chainId: 'eip155:1' } } },
          { source: 'https://example.com/b', provenance: { type: 'seriesRegistry', contract: { chain: 'evm', seriesId: 3 } } },
        ],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    expect('validationErrors' in r).toBe(true)
    if ('validationErrors' in r) {
      expect(r.validationErrors.join(' ')).toMatch(/dpVersion 1\.2\.0.*chainId.*Item #2 has none/s)
    }
  })

  // Round-9 regression guards: wireBody is now derived from signedBytes (the
  // canonical hashing target), so create-mode wireBody MUST equal signedBytes
  // exactly. The previous round-8 fix added id/created but didn't catch the
  // parallel canonicalization in slug/version/blanks/entity-url paths.
  it('CREATE wireBody equals signedBytes exactly (full canonical parity)', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        id: '5a7dde2a-56e3-4f99-87f3-4ded803a7d18',
        created: '2026-05-22T08:30:00Z',
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  // Under PATCH this omitted id and created: the id was in the URL and a partial update never restated
  // an immutable field. PUT replaces the whole document, and both are inside the signed payload, so
  // omitting either would both fail the feed's identity check and leave the delivered bytes different
  // from the signed ones.
  it('EDIT wireBody equals signedBytes exactly, including id and created', () => {
    const existing: Playlist = {
      ...basePlaylist,
      id: '5a7dde2a-56e3-4f99-87f3-4ded803a7d18',
      created: '2026-05-20T08:30:00Z',
    }
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited' },
      walletDID: WALLET,
      base: existing,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.id).toBe('5a7dde2a-56e3-4f99-87f3-4ded803a7d18')
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.wireBody.id).toBe('5a7dde2a-56e3-4f99-87f3-4ded803a7d18')
    expect(r.wireBody.created).toBe(r.signedBytes.created)
  })

  it('signs and sends members it does not know, so the feed can refuse them by name', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, extraField: 'kept' } as unknown as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.extraField).toBe('kept')
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('keeps a member it does not know when the paste replaces a stored playlist', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, extraField: 'kept' } as unknown as Playlist,
      walletDID: WALLET,
      base: basePlaylist,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.extraField).toBe('kept')
  })

  // A pasted entry is content even when blank: it is kept or refused, never removed.
  it('refuses a pasted blank curator entry with extensions off instead of removing it', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, curators: [{ name: '', key: '', url: '' }] },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/curators/)
  })

  it('refuses a rendition the schema rejects instead of signing without it', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        items: [{ source: 'https://example.com/a', renditions: [{ uri: 'https://example.com/b' }] }],
      } as unknown as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    expect('validationErrors' in r && r.validationErrors.join()).toMatch(/renditions/)
  })

  it('empty curators array is handled identically in signed and wire', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        id: '6ad21403-a426-47bf-8cd3-30f6697bdeb8',
        created: '2026-05-22T00:00:00Z',
        curators: [],
      },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('blank summary / coverImage handled identically (stripped or kept) in signed and wire', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        ...basePlaylist,
        id: '6ad21403-a426-47bf-8cd3-30f6697bdeb8',
        created: '2026-05-22T00:00:00Z',
        summary: '',
        coverImage: '',
      } as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })
})

describe('preparePlaylistForPublish — extensions off or unknown (§3.7)', () => {
  const unlisted: Playlist = { ...basePlaylist, visibility: 'unlisted' }

  it.each(['unlisted', '', 'friends-only'])('refuses a create marked %j with extensions off', (v) => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, visibility: v },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/would make the playlist public/)
  })

  it('refuses an edit that newly adds a non-public visibility with extensions off', () => {
    const base: Playlist = { ...basePlaylist, id: 'b78f5766-11ec-46f9-8af3-ca654c22172a', created: '2026-09-27T00:00:00Z' }
    const r = preparePlaylistForPublish({
      rawDocument: { ...base, visibility: 'unlisted' },
      walletDID: WALLET,
      base,
      extensions: 'off',
    })
    expect('validationErrors' in r).toBe(true)
  })

  it('still publishes an explicit "public" with extensions off', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, visibility: 'public' },
      walletDID: WALLET,
      extensions: 'off',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.visibility).toBe('public')
  })

  it('refuses every playlist while the extension state is unknown', () => {
    for (const rawDocument of [basePlaylist, unlisted]) {
      const r = preparePlaylistForPublish({ rawDocument, walletDID: WALLET, extensions: 'unknown' })
      expect('validationErrors' in r && r.validationErrors[0]).toMatch(/not known yet/)
    }
  })

  it('keeps a non-public visibility through the strip, so a JSON preview cannot drop it', () => {
    expect(stripPlaylistExtensionFields(unlisted).visibility).toBe('unlisted')
    expect(stripPlaylistExtensionFields({ ...basePlaylist, visibility: 'public' })).not.toHaveProperty(
      'visibility'
    )
  })
})

describe('preparePlaylistForPublish — edit', () => {
  it('merges patch with base and ensures wallet curator on the result', () => {
    const existing: Playlist = {
      ...basePlaylist,
      id: '088ce837-edef-45d0-839b-94af867081a6',
      curators: [{ name: 'NODE', key: DID_KEY, url: '' }],
    }
    const patch: Playlist = {
      ...basePlaylist,
      title: 'Season 1 — edited',
      items: existing.items,
    }
    const r = preparePlaylistForPublish({
      rawDocument: patch,
      walletDID: WALLET,
      base: existing,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedPayload.title).toBe('Season 1 — edited')
    // Wallet appended even though merged inherited did:key curator from base.
    expect(r.signedPayload.curators?.some((c) => c.key === WALLET)).toBe(true)
    expect(r.signedPayload.curators?.some((c) => c.key === DID_KEY)).toBe(true)
    // wireBody is exactly what was signed — a replace sends the whole document.
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('idempotent when the merged document already declares the wallet', () => {
    const existing: Playlist = {
      ...basePlaylist,
      curators: [{ name: 'Sean', key: WALLET, url: '' }],
    }
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited' },
      walletDID: WALLET,
      base: existing,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedPayload.curators).toEqual([{ name: 'Sean', key: WALLET }])
    expect(r.toasts.some((t) => /curator/i.test(t.title))).toBe(false) // no curator injection happened
  })

  it('preserves existing dpVersion when patch omits it (JSON-tab edit regression)', () => {
    const existing: Playlist = { ...basePlaylist, dpVersion: '2.0.0' }
    const { dpVersion: _d, ...patchFields } = basePlaylist
    const r = preparePlaylistForPublish({
      rawDocument: { ...patchFields, title: 'edited' } as Playlist,
      walletDID: WALLET,
      base: existing,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedPayload.dpVersion).toBe('2.0.0')
    expect(r.signedBytes.dpVersion).toBe('2.0.0')
  })

  it('auto-fills a slug for a slugless playlist, surfaces it on signedPayload, and receipts it', () => {
    const { slug: _drop, ...noSlug } = {
      ...basePlaylist,
      // Real UUID → id[:8] is 8 clean hex chars (no intra-id hyphen).
      id: 'abcd1234-5678-90ab-cdef-1234567890ab',
      slug: undefined,
    }
    void _drop
    const r = preparePlaylistForPublish({
      rawDocument: noSlug as Playlist,
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.slug).toBe('season-1-abcd1234')
    // The typed document the review renders from carries the resolved slug,
    // so the signer sees the final feed URL before signing.
    expect(r.signedPayload.slug).toBe('season-1-abcd1234')
    expect(r.wireBody.slug).toBe(r.signedBytes.slug)
    const slugToast = r.toasts.find((t) => /slug/i.test(t.title))
    expect(slugToast?.description).toContain('season-1-abcd1234')
  })

  it('does not receipt a slug when the author already provided one', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, slug: 'my-chosen-slug' },
      walletDID: WALLET,
      extensions: 'on',
    })
    ok<Playlist>(r)
    expect(r.signedBytes.slug).toBe('my-chosen-slug')
    expect(r.toasts.some((t) => /slug/i.test(t.title))).toBe(false)
  })
})

// ----------------------------------------------------------------------------
// Channel
// ----------------------------------------------------------------------------

const baseChannel: Channel = {
  id: '6989116b-2219-4548-8401-77906b0f4ebe',
  created: '2026-05-22T00:00:00Z',
  title: 'OCCUPY',
  slug: 'occupy',
  version: '1.0.0',
  playlists: ['https://feed.example.com/p.json'],
  publisher: { name: 'NODE', key: WALLET, url: 'https://node.art' },
}

describe('prepareChannelForPublish — create', () => {
  it('passes a fully-valid channel through unchanged', () => {
    const r = prepareChannelForPublish({
      rawDocument: baseChannel,
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.signedPayload.publisher).toEqual(baseChannel.publisher)
    expect(r.wireBody.publisher).toEqual(r.signedBytes.publisher)
    expect(r.toasts).toHaveLength(0)
  })

  it('replaces did:key publisher key with wallet; wire matches signed bytes', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        publisher: { name: 'NODE', key: DID_KEY, url: 'https://node.art' },
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.signedPayload.publisher?.key).toBe(WALLET)
    expect(r.signedPayload.publisher?.name).toBe('NODE')
    expect(r.signedPayload.publisher?.url).toBe('https://node.art')
    // Identity invariant: wire body equals signed bytes exactly on create.
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('returns validation errors when injected publisher has empty name', () => {
    const r = prepareChannelForPublish({
      rawDocument: { ...baseChannel, publisher: undefined },
      walletDID: WALLET,
    })
    expect('validationErrors' in r).toBe(true)
    if ('validationErrors' in r) {
      expect(r.validationErrors.some((e) => /publisher.*name/i.test(e))).toBe(true)
    }
  })
})

describe('prepareChannelForPublish — edit (round-6 regression guards)', () => {
  // The bug: edit path signed the wallet-repaired `merged.publisher` but
  // built the PATCH body from the original imported `patchFields.publisher`.
  // After consolidation, both come from `merged` by construction.
  it('repaired publisher flows into BOTH signed payload and wire body', () => {
    const existing: Channel = {
      ...baseChannel,
      id: '637487c8-84f6-4d9a-8a63-8fab826509cf',
      publisher: { name: 'NODE', key: DID_KEY, url: 'https://node.art' },
    }
    const patch: Channel = {
      ...baseChannel,
      title: 'OCCUPY — Season 2',
      publisher: { name: 'NODE', key: DID_KEY, url: 'https://node.art' },
    }
    const r = prepareChannelForPublish({
      rawDocument: patch,
      walletDID: WALLET,
      base: existing,
    })
    ok<Channel>(r)
    expect(r.signedPayload.publisher?.key).toBe(WALLET)
    // Edit-mode invariant: the wire body is exactly the signed bytes. Publisher specifically must match
    // (round-6 regression: signed payload and update body were built from different sources).
    expect(r.wireBody.publisher).toEqual(r.signedBytes.publisher)
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.toasts.some((t) => /publisher/i.test(t.title))).toBe(true)
  })

  it('idempotent when merged.publisher already matches wallet', () => {
    const existing: Channel = { ...baseChannel } // publisher.key already = WALLET
    const r = prepareChannelForPublish({
      rawDocument: { ...baseChannel, title: 'edited' },
      walletDID: WALLET,
      base: existing,
    })
    ok<Channel>(r)
    expect(r.toasts).toHaveLength(0)
  })

  it('preserves existing version when patch omits it (JSON-tab edit regression)', () => {
    const existing: Channel = { ...baseChannel, version: '2.0.0' }
    const { version: _v, ...patchFields } = baseChannel
    const r = prepareChannelForPublish({
      rawDocument: { ...patchFields, title: 'edited' } as Channel,
      walletDID: WALLET,
      base: existing,
    })
    ok<Channel>(r)
    expect(r.signedPayload.version).toBe('2.0.0')
    expect(r.signedBytes.version).toBe('2.0.0')
  })

  // Round-9 regression guards: full canonical parity. wireBody must equal
  // signedBytes exactly (on create) or signedBytes minus id+created (on
  // edit), with no parallel canonicalization paths producing drift.
  it('CREATE wireBody equals signedBytes exactly (full canonical parity)', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        id: 'ff097283-69d0-4019-860d-29290f7f3300',
        created: '2026-05-22T08:30:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  // See the playlist counterpart: PUT sends the whole signed document, id and created included.
  it('EDIT wireBody equals signedBytes exactly, including id and created', () => {
    const existing: Channel = {
      ...baseChannel,
      id: 'ff097283-69d0-4019-860d-29290f7f3300',
      created: '2026-05-20T08:30:00Z',
    }
    const r = prepareChannelForPublish({
      rawDocument: { ...baseChannel, title: 'edited' },
      walletDID: WALLET,
      base: existing,
    })
    ok<Channel>(r)
    expect(r.signedBytes.id).toBe('ff097283-69d0-4019-860d-29290f7f3300')
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.wireBody.id).toBe('ff097283-69d0-4019-860d-29290f7f3300')
    expect(r.wireBody.created).toBe(r.signedBytes.created)
  })

  // Channel-specific cases the reviewer explicitly named. Each one was a
  // potential drift point where the previous hand-built wireBody could
  // diverge from what the canonicalizer produced.
  it('channel CREATE with no slug — auto-generated slug appears identically in signed and wire', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        slug: undefined,
        id: 'd0af4528-d39a-4d8b-8097-09454729584d',
        created: '2026-05-22T00:00:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
    // And the auto-generated slug is actually present (not undefined).
    expect(typeof r.wireBody.slug).toBe('string')
    expect((r.wireBody.slug as string).length).toBeGreaterThan(0)
  })

  it('channel CREATE with blank version — defaulted version appears identically in signed and wire', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        version: '',
        id: 'd0af4528-d39a-4d8b-8097-09454729584d',
        created: '2026-05-22T00:00:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.wireBody.version).toBe('1.0.0')
  })

  it('channel CREATE with blank summary/coverImage — stripped identically in signed and wire', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        summary: '',
        coverImage: '',
        id: 'd0af4528-d39a-4d8b-8097-09454729584d',
        created: '2026-05-22T00:00:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
    expect(r.wireBody.summary).toBeUndefined()
    expect(r.wireBody.coverImage).toBeUndefined()
  })

  it('channel CREATE with empty entity url — normalized identically in signed and wire', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        publisher: { name: 'NODE', key: WALLET, url: '' },
        id: 'd0af4528-d39a-4d8b-8097-09454729584d',
        created: '2026-05-22T00:00:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
    // entityWire drops empty url
    const pub = r.wireBody.publisher as { name: string; key: string; url?: string }
    expect(pub.url).toBeUndefined()
  })

  it('channel CREATE with empty curators array — handled identically in signed and wire', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        curators: [],
        id: 'd0af4528-d39a-4d8b-8097-09454729584d',
        created: '2026-05-22T00:00:00Z',
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })

  it('does not throw on malformed pasted publisher (non-string key) and reports validation', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        publisher: {
          name: 'NODE',
          key: 123 as unknown as string,
          url: '',
        },
      },
      walletDID: WALLET,
    })
    // ensureChannelWalletPublisher coerces and replaces key with wallet;
    // no validation error should result here, and previousKey reported as
    // undefined would make the toast pick the "Publisher added" branch.
    ok<Channel>(r)
    expect(r.signedPayload.publisher?.key).toBe(WALLET)
    expect(r.wireBody.publisher).toEqual(r.signedBytes.publisher)
  })

  it('returns validation errors for invalid playlist URI', () => {
    const originalEnv = { ...import.meta.env }
    delete (import.meta.env as Record<string, unknown>).VITE_DEBUG_MODE
    try {
      const r = prepareChannelForPublish({
        rawDocument: {
          ...baseChannel,
          playlists: ['http://example.com/insecure.json'],
        },
        walletDID: WALLET,
      })
      expect('validationErrors' in r).toBe(true)
      if ('validationErrors' in r) {
        expect(r.validationErrors.some((e) => /playlists\[0\]/i.test(e))).toBe(true)
      }
    } finally {
      ;(import.meta.env as Record<string, unknown>).VITE_DEBUG_MODE =
        originalEnv.VITE_DEBUG_MODE
    }
  })

  it('normalizes key-only channel curators before signing', () => {
    const r = prepareChannelForPublish({
      rawDocument: {
        ...baseChannel,
        curators: [{ key: WALLET } as Entity],
      },
      walletDID: WALLET,
    })
    ok<Channel>(r)
    expect(r.signedPayload.curators?.[0]).toEqual({
      name: '',
      key: WALLET,
      url: undefined,
    })
  })
})



/**
 * Core mode plus replace is the combination that only became dangerous when updates moved from PATCH to
 * PUT. Stripping shapes a create; on a replace it erases, because the whole document is sent. `curators`
 * is the sharpest case — it is the feed's owner set, a replace may not change it, and the wallet is only
 * re-added when extensions are on, so a stripped replace carries no owner at all.
 */
describe('core mode never silently strips a stored document on replace', () => {
  const withExtensions: Playlist = {
    ...basePlaylist,
    id: '0d0bb683-8609-42db-8766-7cb728d2df96',
    created: '2026-05-20T08:30:00Z',
    curators: [{ name: 'NODE', key: DID_KEY, url: '' }],
    summary: 'a summary the user cannot see in core mode',
  }

  it('refuses the replace and names what would be lost', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited in core mode' },
      walletDID: WALLET,
      base: withExtensions,
      extensions: 'off',
    })
    expect('validationErrors' in r).toBe(true)
    const [message] = (r as { validationErrors: string[] }).validationErrors
    expect(message).toContain('curators')
    expect(message).toContain('summary')
    expect(message).toMatch(/enable extensions/i)
  })

  it('refuses on item-level extension data too', () => {
    const base: Playlist = {
      ...basePlaylist,
      id: 'dc219976-5f8f-455a-86e0-781cd6eb2b42',
      created: '2026-05-20T08:30:00Z',
      items: basePlaylist.items.map((i) => ({ ...i, displayAt: '2026-07-21T00:00:00' })),
    }
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited' },
      walletDID: WALLET,
      base,
      extensions: 'off',
    })
    expect('validationErrors' in r).toBe(true)
    expect((r as { validationErrors: string[] }).validationErrors[0]).toContain('items[].displayAt')
  })

  // `renditions` is a playlists-extension item field the core schema does not describe, so with
  // extensions off no check would see an invalid entry (here: no `mediaType`) before it is signed.
  const withRenditions = basePlaylist.items.map((i) => ({
    ...i,
    renditions: [{ uri: 'https://example.com/video.m3u8' }],
  })) as unknown as Playlist['items']

  it('refuses item renditions on create with extensions off', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, items: withRenditions },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r).toBe(true)
    expect((r as { validationErrors: string[] }).validationErrors[0]).toContain('items[].renditions')
  })

  it('refuses item renditions on replace with extensions off, pasted or stored', () => {
    const stored: Playlist = {
      ...basePlaylist,
      id: 'dc219976-5f8f-455a-86e0-781cd6eb2b42',
      created: '2026-05-20T08:30:00Z',
    }
    const pasted = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, items: withRenditions },
      walletDID: WALLET,
      base: stored,
      extensions: 'off',
    })
    const erased = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited' },
      walletDID: WALLET,
      base: { ...stored, items: withRenditions },
      extensions: 'off',
    })
    for (const r of [pasted, erased]) {
      expect('validationErrors' in r).toBe(true)
      expect((r as { validationErrors: string[] }).validationErrors[0]).toContain('items[].renditions')
    }
  })

  // The payload keeps an empty or wrong-typed `openAt`, and the core schema does not describe it.
  it.each([[''], [5], [null]])(
    'refuses openAt %j with extensions off, on create and on replace',
    (openAt) => {
      const stored: Playlist = {
        ...basePlaylist,
        id: 'dc219976-5f8f-455a-86e0-781cd6eb2b42',
        created: '2026-05-20T08:30:00Z',
      }
      const withOpenAt = { ...basePlaylist, openAt } as unknown as Playlist
      const results = [
        preparePlaylistForPublish({ rawDocument: withOpenAt, walletDID: WALLET, extensions: 'off' }),
        preparePlaylistForPublish({
          rawDocument: withOpenAt,
          walletDID: WALLET,
          base: stored,
          extensions: 'off',
        }),
        preparePlaylistForPublish({
          rawDocument: { ...basePlaylist, title: 'edited' },
          walletDID: WALLET,
          base: { ...stored, openAt } as unknown as Playlist,
          extensions: 'off',
        }),
      ]
      for (const r of results) {
        expect('validationErrors' in r).toBe(true)
        expect((r as { validationErrors: string[] }).validationErrors[0]).toContain('openAt')
      }
    }
  )

  // A create has nothing stored to erase, so core mode must still shape the payload rather than refuse.
  it('refuses on create too: the fields would silently go unpublished', () => {
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, summary: 'dropped', curators: [{ name: 'N', key: DID_KEY }] },
      walletDID: WALLET,
      extensions: 'off',
    })
    expect('validationErrors' in r && r.validationErrors[0]).toMatch(/extensions are off/)
  })

  // A stored document with no extension data is safe to replace in core mode.
  it('allows the replace when the stored document carries no extension fields', () => {
    const plain: Playlist = { ...basePlaylist, id: '210065cb-4883-48ee-8eaf-fd2c0d08693b', created: '2026-05-20T08:30:00Z' }
    const r = preparePlaylistForPublish({
      rawDocument: { ...basePlaylist, title: 'edited' },
      walletDID: WALLET,
      base: plain,
      extensions: 'off',
    })
    ok<Playlist>(r)
    expect(r.wireBody).toEqual(r.signedBytes)
  })
})

describe('the channels and playlist schemas decide what is publishable (dp1-js)', () => {
  const channel: Channel = {
    id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
    slug: 'occupy',
    title: 'OCCUPY',
    version: '1.0.0',
    created: '2026-05-20T08:30:00Z',
    playlists: ['https://feed.example.com/p.json'],
    publisher: { name: 'NODE', key: WALLET },
  }
  const publish = (patch: Partial<Channel>) =>
    prepareChannelForPublish({ rawDocument: { ...channel, ...patch }, walletDID: WALLET })

  it('accepts a curator without a DID key and a cover image on any URI scheme', () => {
    const r = publish({
      curators: [{ name: 'Keyless' }],
      coverImage: 'data:image/png;base64,iVBORw0KGgo=',
    })
    expect(r).not.toHaveProperty('validationErrors')
    expect((r as { wireBody: Record<string, unknown> }).wireBody.curators).toEqual([
      { name: 'Keyless' },
    ])
  })

  it('keeps a blank curator entry the document lists (only the form drops its own rows)', () => {
    const r = publish({ curators: [{ name: '', key: '', url: '' }] })
    expect((r as { wireBody: Record<string, unknown> }).wireBody.curators).toEqual([{ name: '' }])
  })

  it.each([
    [{ slug: 'OCCUPY' }, /^slug must match pattern/],
    [{ title: 'x'.repeat(201) }, /^title must NOT have more than 200 characters/],
    [{ summary: 'x'.repeat(2001) }, /^summary must NOT have more than 2000 characters/],
    [{ coverImage: 'not a uri' }, /^coverImage must match format "uri"/],
  ] as Array<[Partial<Channel>, RegExp]>)('refuses %o', (patch, message) => {
    const r = publish(patch) as { validationErrors: string[] }
    expect(r.validationErrors.join('\n')).toMatch(message)
  })

  it('refuses a playlist item the schema rejects, before the wallet is asked', () => {
    const r = preparePlaylistForPublish({
      rawDocument: {
        dpVersion: '1.1.0',
        title: 'T',
        items: [{ id: 'not-a-uuid', source: 'https://example.com/a' }],
      },
      walletDID: WALLET,
      extensions: 'on',
    }) as { validationErrors: string[] }
    expect(r.validationErrors).toContain('items[0].id must match format "uuid"')
  })
})
