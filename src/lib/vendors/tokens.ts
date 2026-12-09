import type { VendorToken } from './types'

/** CAIP-2 chain ids of the networks the vendors report (DP-1 v1.2.0 §6). */
export const ETHEREUM_MAINNET = 'eip155:1'
export const TEZOS_MAINNET = 'tezos:NetXdQprcVkpaWU'

/**
 * Token identity: (chainId, address, tokenId), DP-1 §6. Address and token id alone are not an
 * identity — the same address can hold a different contract on another network. EVM addresses
 * compare case-insensitively; Tezos KT1… addresses are case-sensitive and kept as written.
 */
export function vendorTokenKey(token: Pick<VendorToken, 'chain' | 'chainId' | 'contractAddress' | 'tokenId'>): string {
  const address = token.chain === 'evm' ? token.contractAddress.toLowerCase() : token.contractAddress
  return `${token.chainId}:${address}:${token.tokenId}`
}

/**
 * Item sources must be https. A series replaces the whole playlist, and the publish
 * gate (validateItemSourceURI) would only reject a data:, ar:, onchfs: or http:
 * source after that, blocking the publish over one token. Dropping the source here
 * makes such a token count as "no renderable URL" in the preview instead.
 */
function httpsOrNull(source: string | null): string | null {
  if (!source) return null
  try {
    return new URL(source).protocol === 'https:' ? source : null
  } catch {
    return null
  }
}

/**
 * Final ordering contract for every vendor loader: keep https sources only,
 * deduplicate by token identity — chainId + contract + tokenId (vendorTokenKey; first
 * occurrence wins; a Feral File series can span an Ethereum and a Tezos contract) — and sort by
 * mintNumber ascending.
 *
 * Sorting client-side is deliberate rather than trusting vendor order: objkt's
 * token_id is a string column, so its server-side ordering is lexicographic
 * ("1", "10", "2"), and a sparse mint spec is fetched in batches whose results
 * only interleave correctly after a sort.
 */
export function finalizeTokens(tokens: VendorToken[]): VendorToken[] {
  const seen = new Set<string>()
  const unique: VendorToken[] = []
  for (const token of tokens) {
    const key = vendorTokenKey(token)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push({ ...token, source: httpsOrNull(token.source) })
  }
  unique.sort((a, b) => a.mintNumber - b.mintNumber)
  return unique
}
