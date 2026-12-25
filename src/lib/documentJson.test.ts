import { describe, expect, it } from 'vitest'
import { parseDocumentJson, pasteRefusal } from './documentJson'
import { pastedTypeErrors } from './dp1Schema'
import { describeReviewDocument, parseReviewDocument } from './reviewDocument'

const item = { source: 'https://a.example/x' }
const playlist = { title: 't', items: [item] }
const channel = { title: 'c', playlists: ['https://a.example/api/v1/playlists/x'] }

const review = (doc: object) => parseReviewDocument(JSON.stringify(doc), { extensionsEnabled: true })

describe('parseDocumentJson', () => {
  it.each([
    ['title', '{"title":"a","title":"b","items":[]}'],
    ['source', '{"items":[{"source":"a:1","source":"a:2"}]}'],
    ['items', '{"items":[],"items":[]}'],
    ['title, spelled with an escape', '{"title":"a","\\u0074itle":"b"}'],
  ])('refuses a repeated %s', (_name, text) => {
    expect(parseDocumentJson(text)).toEqual({
      error: expect.stringMatching(/^Refused: duplicate member name in JSON: ".+"\.$/),
    })
  })

  it('refuses a number JSON.parse would turn into Infinity', () => {
    expect(parseDocumentJson('{"duration":1e400}')).toEqual({ error: 'Refused: non-finite number in JSON.' })
  })

  it('keeps the plain message for text that is not JSON', () => {
    expect(parseDocumentJson('{')).toEqual({ error: 'Not valid JSON.' })
  })

  it('accepts the same name in different objects', () => {
    expect(parseDocumentJson('{"a":{"a":1},"b":[{"a":1},{"a":2}]}')).toHaveProperty('value')
  })
})

describe('pasteRefusal', () => {
  it('names a refusal and stays quiet on text that is not JSON yet', () => {
    expect(pasteRefusal('playlist', '{"title":"a","title":"b"}')).toBe('Refused: duplicate member name in JSON: "title".')
    expect(pasteRefusal('channel', '{"curators":"x"}')).toBe('curators must be array.')
    expect(pasteRefusal('playlist', '{"title":')).toBeNull()
    expect(pasteRefusal('playlist', '')).toBeNull()
  })
})

describe('parseReviewDocument — wrong JSON types', () => {
  it.each([
    [playlist, { curators: 'x' }, 'curators must be array.'],
    [playlist, { curators: [null] }, 'curators[0] must be object.'],
    [playlist, { curators: [{ name: 5 }] }, 'curators[0].name must be string.'],
    [playlist, { slug: 5 }, 'slug must be string.'],
    [channel, { curators: 'x' }, 'curators must be array.'],
    [channel, { curators: [null] }, 'curators[0] must be object.'],
    [channel, { publisher: { name: 5 } }, 'publisher.name must be string.'],
    [channel, { slug: 5 }, 'slug must be string.'],
  ])('refuses %o with %o', (base, patch, error) => {
    expect(review({ ...base, ...patch })).toEqual({ error })
  })

  it('refuses curators of the wrong shape when the feed has extensions off', () => {
    const r = parseReviewDocument(JSON.stringify({ ...playlist, curators: 'x' }), { extensionsEnabled: false })
    expect(r).toEqual({ error: 'curators must be array.' })
  })

  // dp1-js stops at such a number before its schema runs, so `curators` was never type-checked.
  const unsafeSeriesId = [{ ...item, provenance: { contract: { seriesId: 9007199254740992 } } }]
  const SERIES_ID = 'items[0].provenance.contract.seriesId is too large for a number; send it as a string.'

  it.each([
    ['x'],
    [[null]],
    [[{ name: 5 }]],
    [undefined],
  ])('refuses a seriesId the validator stops at, whatever curators is: %o', (curators) => {
    expect(review({ ...playlist, items: unsafeSeriesId, curators })).toEqual({ error: SERIES_ID })
  })

  it('refuses it in the form editors too', () => {
    const text = JSON.stringify({ ...playlist, items: unsafeSeriesId, curators: 'x' })
    expect(pasteRefusal('playlist', text)).toBe(SERIES_ID)
  })

  it.each(['playlist', 'channel'] as const)('refuses a non-finite number in a %s value', (kind) => {
    expect(pastedTypeErrors(kind, { title: 't', curators: 'x', duration: Infinity })).toEqual([
      'duration must be a finite number',
    ])
  })

  it.each([
    [{ ...playlist, curators: null, visibility: null, slug: null, note: null }],
    [{ ...playlist, id: '', created: '', dpVersion: '', summary: '', coverImage: '', links: [], curators: [{ key: '', url: '' }] }],
    [{ ...channel, curators: [], summary: '', publisher: { name: '', url: '' } }],
  ])('still shows what the pipeline fills in or leaves out: %o', (doc) => {
    const r = review(doc)
    expect(r).toHaveProperty('doc')
    if ('doc' in r) expect(() => describeReviewDocument(r.doc)).not.toThrow()
  })
})
