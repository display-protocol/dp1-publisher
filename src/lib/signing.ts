/**
 * DP-1 §7.1 wallet (EIP-191) signing. Canonicalization, the payload hash, did:pkh and the
 * signature itself come from dp1-js; only the viem wallet call is ours.
 */

import {
  EthereumAddressToDIDPKH,
  JcsTransform,
  NewEthereumWalletSigner,
  PayloadHashString,
  SignMultiAsync,
} from 'dp1-js'
import type { WalletClient } from 'viem'
import type { Signature } from '@/types/dp1'

/**
 * Strip top-level "signature" and "signatures" fields from JSON
 * DP-1 §7.1: These fields must be removed before canonicalization
 */
export function stripSignatureFields<T extends object>(
  raw: T
): Omit<T, 'signature' | 'signatures'> {
  const { signature, signatures, ...rest } = raw as T & {
    signature?: unknown
    signatures?: unknown
  }
  void signature
  void signatures
  return rest
}

/**
 * Match the document shape after `JSON.stringify` (wire / server parse): omit `undefined`,
 * so JCS hashing aligns with what the feed verifies. In-memory objects from the UI often
 * still have optional fields set to `undefined`, which JSON drops and canonicalize may treat
 * differently from missing keys.
 */
function jsonPayloadStableForSigning(stripped: object): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(stripped)) as Record<string, unknown>
  } catch {
    throw new Error(
      'Document must be JSON-serializable for signing (avoid undefined in arrays, BigInt, or circular refs)'
    )
  }
}

/** The document as the JSON text that goes on the wire, without its signature members. */
function signingJson(raw: object): string {
  return JSON.stringify(jsonPayloadStableForSigning(stripSignatureFields(raw)))
}

/** RFC 8785 form of the document without its signature members. */
export function canonicalPayload(raw: object): string {
  return new TextDecoder().decode(JcsTransform(signingJson(raw)))
}

/** `sha256:<hex>` of the DP-1 signing digest, the value of a signature's `payload_hash`. */
export async function payloadHashString(raw: object): Promise<string> {
  return PayloadHashString(signingJson(raw))
}

/** `did:pkh:eip155:1:<EIP-55 address>`, the `kid` of a wallet signature. */
export function ethereumAddressToDIDPKH(address: string): string {
  return EthereumAddressToDIDPKH(address, 1)
}

/**
 * Sign a DP-1 document (or a replace intent) with EIP-191 personal_sign.
 *
 * dp1-js hashes before the wallet prompt opens, so editing `raw` while it is open does not
 * change what is signed, and it verifies the answer against the account: a wallet that signs
 * with another key, or a contract wallet, is refused here. A rejection passes through.
 *
 * @param role - 'curator' for playlists, 'publisher' for channels
 */
export async function signDocument(
  raw: object,
  walletClient: WalletClient,
  role: 'curator' | 'publisher'
): Promise<Signature> {
  const { account } = walletClient
  if (!account) {
    throw new Error('Wallet client must have an account')
  }

  const signer = NewEthereumWalletSigner(account.address, 1, (message) =>
    walletClient.signMessage({ account, message: { raw: message } })
  )
  // `publisher` is a role of channel signatures only, so dp1-js needs the kind to allow it.
  const kind = role === 'publisher' ? 'channel' : 'playlist'
  const signature = await SignMultiAsync(
    signingJson(raw),
    signer,
    role,
    new Date().toISOString(),
    kind
  )
  return signature as Signature
}
