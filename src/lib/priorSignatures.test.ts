/**
 * Issue #20: discarding an existing signature must be a deliberate act. These
 * helpers decide what counts as "an existing signature someone would lose".
 */

import { describe, it, expect } from 'vitest'
import {
  describePriorSignature,
  extractPriorSignatures,
  foreignSignatures,
  publishAsSignedProblems,
} from '@/lib/priorSignatures'

const DOMAIN_DID = 'did:key:z6MkExampleNodeDomainKey'
const WALLET = 'did:pkh:eip155:1:0x000000000000000000000000000000000000aBcD'

const sig = (over: Record<string, unknown> = {}) => ({
  alg: 'ed25519',
  kid: DOMAIN_DID,
  ts: '2026-08-20T00:00:00Z',
  payload_hash: 'sha256:abc',
  role: 'publisher',
  sig: 'c2ln',
  ...over,
})

describe('extractPriorSignatures', () => {
  it('finds nothing on an unsigned document', () => {
    expect(extractPriorSignatures({ title: 't' })).toEqual([])
    expect(extractPriorSignatures({ title: 't', signatures: [] })).toEqual([])
    expect(extractPriorSignatures({ title: 't', signatures: null, signature: '' })).toEqual([])
    expect(extractPriorSignatures('not an object')).toEqual([])
  })

  it('reads kid, alg and role from each entry', () => {
    expect(extractPriorSignatures({ signatures: [sig(), sig({ role: 'feed', kid: 'did:key:feed' })] })).toEqual([
      { kid: DOMAIN_DID, alg: 'ed25519', role: 'publisher' },
      { kid: 'did:key:feed', alg: 'ed25519', role: 'feed' },
    ])
  })

  it('reports the legacy top-level signature string', () => {
    expect(extractPriorSignatures({ signature: 'ed25519:abc' })).toEqual([{ legacy: true }])
  })

  // A garbled signature is still one that would be thrown away.
  it('reports malformed entries instead of skipping them', () => {
    expect(extractPriorSignatures({ signatures: ['oops', { kid: 7 }] })).toEqual([{}, {}])
    expect(extractPriorSignatures({ signatures: { kid: DOMAIN_DID } })).toEqual([{}])
  })
})

describe('foreignSignatures', () => {
  const prior = extractPriorSignatures({
    signatures: [
      sig(),
      sig({ alg: 'eip191', kid: WALLET, role: 'curator' }),
      sig({ kid: 'did:key:feed', role: 'feed' }),
    ],
  })

  it('keeps another key, drops the wallet\'s own and the feed\'s', () => {
    expect(foreignSignatures(prior, WALLET).map((s) => s.kid)).toEqual([DOMAIN_DID])
  })

  it('counts every non-feed signature while no wallet is connected', () => {
    expect(foreignSignatures(prior, undefined).map((s) => s.kid)).toEqual([DOMAIN_DID, WALLET])
  })

  it('treats a lowercased did:pkh as the same wallet, but compares did:key exactly', () => {
    const lower = [{ kid: WALLET.toLowerCase(), role: 'curator' }]
    expect(foreignSignatures(lower, WALLET)).toEqual([])
    const otherCase = [{ kid: DOMAIN_DID.toLowerCase(), role: 'publisher' }]
    expect(foreignSignatures(otherCase, DOMAIN_DID)).toHaveLength(1)
  })

  it('always counts signatures that name no key', () => {
    expect(foreignSignatures([{ legacy: true }, {}], WALLET)).toHaveLength(2)
  })
})

describe('describePriorSignature', () => {
  it('names the key in full with role and algorithm', () => {
    expect(describePriorSignature({ kid: DOMAIN_DID, alg: 'ed25519', role: 'publisher' })).toBe(
      `${DOMAIN_DID} (role: publisher, ed25519)`
    )
    expect(describePriorSignature({ legacy: true })).toMatch(/legacy/)
    expect(describePriorSignature({})).toBe('unreadable key')
  })
})

describe('publishAsSignedProblems', () => {
  const channel = {
    id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
    slug: 'node',
    created: '2026-08-20T00:00:00Z',
    title: 'NODE',
    version: '1.1.0',
    playlists: ['https://feed.example/api/v1/playlists/p1'],
    signatures: [sig()],
  }
  const playlist = {
    id: '385f79b6-a45f-4c1c-8080-e93a192adccc',
    slug: 'occupy',
    created: '2026-08-20T00:00:00Z',
    title: 'OCCUPY',
    dpVersion: '1.1.0',
    items: [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', source: 'https://example.com/a.png' }],
    signatures: [sig({ role: 'curator' })],
  }

  it('accepts a complete document with an owner-role signature', () => {
    expect(publishAsSignedProblems(channel, 'channel')).toEqual([])
    expect(publishAsSignedProblems(playlist, 'playlist')).toEqual([])
  })

  it('requires a signature in the owner role for the kind', () => {
    const problems = publishAsSignedProblems({ ...playlist, signatures: [sig()] }, 'playlist')
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/"curator" role/)
    expect(publishAsSignedProblems({ ...channel, signatures: [sig({ role: 'feed' })] }, 'channel')[0]).toMatch(
      /"publisher" role/
    )
  })

  // The normal pipeline would fill these in; doing so here would void the signatures.
  it('names everything the feed would need that the document lacks', () => {
    const { slug: _slug, created: _created, ...bare } = playlist
    const problems = publishAsSignedProblems(
      { ...bare, items: [{ source: 'https://example.com/a.png' }, playlist.items[0]] },
      'playlist'
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/"slug"/)
    expect(problems[0]).toMatch(/"created"/)
    expect(problems[0]).toMatch(/an "id" on 1 item/)
    expect(problems[0]).toMatch(/invalidate the signatures/)
  })
})
