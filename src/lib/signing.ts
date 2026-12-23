/**
 * DP-1 §7.1 wallet (EIP-191) signing. Canonicalization, the payload hash and did:pkh come from
 * dp1-js; only the wallet call is ours, until dp1-js can drive an asynchronous signer.
 */

import { EthereumAddressToDIDPKH, JcsTransform, PayloadHashString } from 'dp1-js'
import { hexToBytes, isHex, type WalletClient } from 'viem'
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
 * Sign a DP-1 document with EIP-191 personal message signing
 * 
 * @param raw - The unsigned document (will be canonicalized)
 * @param walletClient - viem WalletClient with account
 * @param role - Signature role ('curator' for playlists, 'publisher' for channels)
 * @returns Complete signature object ready for document's signatures array
 */
export async function signDocument(
  raw: object,
  walletClient: WalletClient,
  role: 'curator' | 'publisher'
): Promise<Signature> {
  if (!walletClient.account) {
    throw new Error('Wallet client must have an account')
  }

  const address = walletClient.account.address
  
  // 1-2. The payload_hash assertion, and the 32-byte digest it spells out.
  const payloadHash = await payloadHashString(raw)
  const digest = hexToBytes(`0x${payloadHash.slice('sha256:'.length)}`)
  
  // 3. Sign digest using EIP-191 personal_sign
  // viem's signMessage will prepend "\x19Ethereum Signed Message:\n32"
  const signature = await walletClient.signMessage({
    account: walletClient.account,
    message: { raw: digest }
  })
  
  // 4. Validate and convert signature to base64url (no padding)
  if (!isHex(signature)) {
    throw new Error('Wallet returned invalid signature (not hex)')
  }
  const sigBytes = hexToBytes(signature)
  if (sigBytes.length !== 65) {
    throw new Error(`Wallet returned signature with unexpected length: ${sigBytes.length} bytes (expected 65 for secp256k1)`)
  }
  const base64url = bytesToBase64Url(sigBytes)
  
  // 5. Construct DID:PKH kid
  const kid = ethereumAddressToDIDPKH(address)
  
  // 6. Current timestamp RFC3339
  const ts = new Date().toISOString()
  
  return {
    alg: 'eip191',
    kid,
    ts,
    payload_hash: payloadHash,
    role,
    sig: base64url
  }
}

/**
 * Convert bytes to base64url (no padding)
 * RFC 4648 §5
 */
function bytesToBase64Url(bytes: Uint8Array): string {
  const base64 = btoa(String.fromCharCode(...bytes))
  return base64
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '') // Remove padding
}
