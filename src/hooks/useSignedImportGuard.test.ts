import { describe, it, expect } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSignedImportGuard } from './useSignedImportGuard'

const DOMAIN_DID = 'did:key:z6MkExampleNodeDomainKey'
const WALLET_A = 'did:pkh:eip155:1:0x000000000000000000000000000000000000aBcD'
const WALLET_B = 'did:pkh:eip155:1:0x1111111111111111111111111111111111111111'

const DOC_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'

const signedBy = (kid: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: DOC_ID,
    title: 't',
    signatures: [{ alg: 'ed25519', kid, role: 'publisher', sig: 's', payload_hash: 'sha256:a' }],
    ...over,
  })
/** What the forms write back into the editor: same document, no signatures. */
const unsignedPreview = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ id: DOC_ID, title: 't', ...over })

describe('useSignedImportGuard', () => {
  it('blocks a document signed by another key until the discard is confirmed', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    expect(result.current.blocked).toBe(false)

    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    expect(result.current.blocked).toBe(true)
    expect(result.current.foreign.map((s) => s.kid)).toEqual([DOMAIN_DID])

    act(() => result.current.setConfirmed(true))
    expect(result.current.blocked).toBe(false)
  })

  it("does not block the wallet's own signature or an unsigned document", () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(WALLET_A)))
    expect(result.current.blocked).toBe(false)
    act(() => result.current.reset())
    act(() => result.current.noteJsonText(unsignedPreview()))
    expect(result.current.blocked).toBe(false)
  })

  // The forms rewrite the editor to an unsigned preview of the imported
  // document, and the user can then type into it. None of these is a decision
  // to discard the signature, and the form still holds the import in each.
  it.each([
    ['unparseable mid-edit text', '{ "title": '],
    ['an emptied editor', '   '],
    ['an edit to the unsigned preview of the same document', unsignedPreview({ title: 'edited' })],
    ['unsigned text that names no id', JSON.stringify({ title: 't' })],
    // The form applies a paste only if it parses as its own document kind, so
    // text with another id can leave the signed import in form state.
    ['unsigned text with a different id that the form would not apply', JSON.stringify({ id: 'other' })],
    ['an unsigned document with a different id', unsignedPreview({ id: 'another-document' })],
  ])('keeps blocking through %s', (_label, text) => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.noteJsonText(text))
    expect(result.current.blocked).toBe(true)
  })

  // Deleting a character of the id and typing it back passes through a
  // "different id" on the way to the same document.
  it('keeps blocking when the id in the unsigned preview is edited and restored', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.noteJsonText(unsignedPreview({ id: DOC_ID.slice(0, -1) })))
    act(() => result.current.noteJsonText(unsignedPreview()))
    expect(result.current.blocked).toBe(true)
  })

  // The form assigns its own id to an import that has none, so the preview
  // carries an id the signed text never had.
  it('keeps blocking when the signed import had no id and the preview has one', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID, { id: undefined })))
    act(() => result.current.noteJsonText(unsignedPreview()))
    expect(result.current.blocked).toBe(true)
  })

  it('ends on reset', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.reset())
    expect(result.current.blocked).toBe(false)
  })

  it('keeps the confirmation while the same signed document is edited', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.setConfirmed(true))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID, { title: 'edited' })))
    expect(result.current.blocked).toBe(false)
  })

  // Same signer, different document: the confirmation was not given for this one.
  it('re-arms for another document from the same signer', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.setConfirmed(true))

    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID, { id: 'another-document' })))
    expect(result.current.blocked).toBe(true)

    act(() => result.current.setConfirmed(true))
    act(() =>
      result.current.noteJsonText(
        JSON.stringify({
          id: 'another-document',
          title: 't',
          signatures: [{ alg: 'ed25519', kid: DOMAIN_DID, role: 'publisher', sig: 'other', payload_hash: 'sha256:b' }],
        })
      )
    )
    expect(result.current.blocked).toBe(true)
  })

  // The form applies a paste only if it parses as its own kind. Signed text it
  // ignored must not swap a blocking entry for one with nothing foreign in it.
  it.each([
    ["the wallet's own signed document", signedBy(WALLET_A, { id: 'own-playlist' })],
    ['a bare feed-role signature', JSON.stringify({ signatures: [{ role: 'feed' }] })],
  ])('keeps blocking, and keeps naming the first signer, after %s is pasted over it', (_label, text) => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.noteJsonText(text))
    expect(result.current.blocked).toBe(true)
    expect(result.current.foreign.map((s) => s.kid)).toEqual([DOMAIN_DID])
  })

  it('lists both signers when a second foreign-signed document follows the first', () => {
    const { result } = renderHook(() => useSignedImportGuard(WALLET_A))
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.noteJsonText(signedBy(WALLET_B, { id: 'another-document' })))
    expect(result.current.foreign.map((s) => s.kid)).toEqual([DOMAIN_DID, WALLET_B])
    expect(result.current.blocked).toBe(true)
  })

  it('voids the confirmation when the wallet changes', () => {
    const { result, rerender } = renderHook(({ did }) => useSignedImportGuard(did), {
      initialProps: { did: WALLET_A },
    })
    act(() => result.current.noteJsonText(signedBy(DOMAIN_DID)))
    act(() => result.current.setConfirmed(true))
    expect(result.current.blocked).toBe(false)

    rerender({ did: WALLET_B })
    expect(result.current.blocked).toBe(true)
    rerender({ did: WALLET_A })
    expect(result.current.blocked).toBe(false)
  })

  it('stops blocking once the wallet that signed the document is connected', () => {
    const { result, rerender } = renderHook(({ did }) => useSignedImportGuard(did), {
      initialProps: { did: WALLET_A },
    })
    act(() => result.current.noteJsonText(signedBy(WALLET_B)))
    expect(result.current.blocked).toBe(true)
    rerender({ did: WALLET_B })
    expect(result.current.blocked).toBe(false)
  })
})
