/**
 * Signatures a pasted or imported document already carries, and the rules for
 * what the publisher may do with them (issue #20).
 *
 * Invariant: **discarding an existing signature must be a deliberate act.**
 * Every import surface used to strip `signatures` on parse and re-sign with the
 * connected wallet. For a document signed by someone else's key (a partner's
 * ed25519 domain key, say) that silently swaps the publishing identity: the
 * wallet is written into `publisher.key` / `curators[]` and becomes the owner
 * the feed records, permanently for a channel.
 *
 * This module is the single place that reads signature members off untrusted
 * JSON. Import surfaces call it *before* normalizing, then either
 *   - publish the document exactly as signed (`publishAsSignedProblems`), or
 *   - obtain an explicit confirmation naming the keys being discarded.
 *
 * Nothing here verifies a signature cryptographically. The feed is the
 * authority on that; these are descriptions for the person deciding.
 */

/** One signature found on an imported document, as much of it as was readable. */
export interface PriorSignature {
  /** Signer DID. Absent on a malformed entry and on the legacy v1.0.x string. */
  kid?: string
  alg?: string
  role?: string
  /** True for the legacy top-level `signature` string, which names no key. */
  legacy?: boolean
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined

/**
 * Read every signature the document carries. Tolerant by design: the input is
 * unvalidated JSON, and a malformed entry is still something that would be
 * thrown away, so it is reported (with whatever fields were readable) rather
 * than skipped. Skipping would turn a garbled signature into a silent discard.
 */
export function extractPriorSignatures(raw: unknown): PriorSignature[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const { signatures, signature } = raw as { signatures?: unknown; signature?: unknown }
  const found: PriorSignature[] = []
  if (Array.isArray(signatures)) {
    for (const entry of signatures) {
      const e =
        entry && typeof entry === 'object' && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : {}
      found.push({ kid: str(e.kid), alg: str(e.alg), role: str(e.role) })
    }
  } else if (signatures !== undefined && signatures !== null && signatures !== '') {
    // Not an array, but present: an unreadable signature block is still one.
    found.push({})
  }
  if (signature !== undefined && signature !== null && signature !== '') {
    found.push({ legacy: true })
  }
  return found
}

/**
 * The same key, for the purpose of "is this my own signature".
 *
 * An EVM address is case-insensitive, and did:pkh documents in the wild carry
 * both the checksummed and the lowercased form. Other DID methods (did:key is
 * base58) are case-sensitive and compared exactly.
 */
function sameKey(a: string, b: string): boolean {
  if (a === b) return true
  const evm = 'did:pkh:eip155:'
  return a.startsWith(evm) && b.startsWith(evm) && a.toLowerCase() === b.toLowerCase()
}

/**
 * The signatures whose loss changes who the document speaks for: everything
 * except the connected wallet's own and the feed's.
 *
 * - The wallet's own signature is replaced by a fresh one from the same key,
 *   so the identity is unchanged. This is the everyday round trip of pasting
 *   back a document fetched from the feed, and it stays friction-free.
 * - A `feed`-role signature is the feed's receipt, added to every stored
 *   document and re-added on the next write. It is never the author's.
 *   **Trust assumption:** `role` is a self-declared label that the signature
 *   does not cover, and this client does not know the feed's key, so anything
 *   labelled `feed` is taken at its word and dropped without asking. That is
 *   acceptable because a feed-role signature authorizes nothing (ownership
 *   needs the owner role), so the worst case is losing another deployment's
 *   receipt. An author's signature mislabelled `feed` would be lost the same
 *   way; the feed would not have honoured it as an owner's either.
 *
 * With no wallet connected nothing can be recognized as the user's own, so
 * every non-feed signature counts.
 */
export function foreignSignatures(
  prior: PriorSignature[],
  walletDID: string | undefined
): PriorSignature[] {
  return prior.filter((s) => {
    if (s.role === 'feed') return false
    if (s.kid && walletDID && sameKey(s.kid, walletDID)) return false
    return true
  })
}

/** One line naming a signature for the person deciding its fate. */
export function describePriorSignature(s: PriorSignature): string {
  if (s.legacy) return 'legacy signature (names no key)'
  const key = s.kid ?? 'unreadable key'
  const detail = [s.role ? `role: ${s.role}` : null, s.alg].filter(Boolean).join(', ')
  return detail ? `${key} (${detail})` : key
}

const OWNER_ROLE = { playlist: 'curator', channel: 'publisher' } as const

/**
 * Why this document cannot be published exactly as signed, or `[]` if it can.
 *
 * Publishing as signed sends the pasted bytes untouched, so none of the usual
 * repairs (default slug, minted ids, injected identity) are available: any of
 * them would change the signed content and void the signatures being kept.
 * These checks therefore cover precisely what the normal pipeline would have
 * filled in, plus the one thing that makes the path meaningful at all, an
 * owner-role signature. They mirror the feed's create rules (dp1-feed-v2
 * `docs/api_design.md`, "POST (create) — open") as a UX hint only; the feed
 * still decides, and its refusal is shown verbatim when it disagrees.
 */
export function publishAsSignedProblems(
  raw: Record<string, unknown>,
  kind: keyof typeof OWNER_ROLE
): string[] {
  const problems: string[] = []
  const ownerRole = OWNER_ROLE[kind]
  const hasOwnerSignature = extractPriorSignatures(raw).some(
    (s) => s.role === ownerRole && s.kid
  )
  if (!hasOwnerSignature) {
    problems.push(
      `None of its signatures is in the "${ownerRole}" role, which the feed requires from the owner of a ${kind}.`
    )
  }
  const missing: string[] = []
  for (const field of ['id', 'slug', 'created'] as const) {
    if (!str(raw[field])) missing.push(`"${field}"`)
  }
  if (kind === 'playlist' && Array.isArray(raw.items)) {
    const withoutId = raw.items.filter(
      (it) => !it || typeof it !== 'object' || !str((it as { id?: unknown }).id)
    ).length
    if (withoutId > 0) {
      missing.push(withoutId === 1 ? 'an "id" on 1 item' : `an "id" on ${withoutId} items`)
    }
  }
  if (missing.length > 0) {
    problems.push(
      `It is missing ${missing.join(', ')}. The feed stores a signed document verbatim and fills nothing in, ` +
        `and adding it here would invalidate the signatures.`
    )
  }
  return problems
}
