import { useCallback, useMemo, useState } from 'react'
import {
  extractPriorSignatures,
  foreignSignatures,
  type PriorSignature,
} from '@/lib/priorSignatures'

interface SignedImport {
  /**
   * Every signature seen on signed text since the last reset, unfiltered and
   * de-duplicated. Only ever grows between resets; see `noteJsonText`.
   */
  signatures: PriorSignature[]
  /**
   * Identity of the latest signed text: its id plus the raw signature members
   * (`sig` and `payload_hash` included). Two documents from the same signer
   * differ here, so a confirmation given for one never covers the other.
   */
  fingerprint: string
  /** The wallet DID the discard was confirmed under, if it has been. */
  confirmedFor: string | null
}

const documentIdOf = (parsed: unknown): string | undefined => {
  const id = (parsed as { id?: unknown } | null)?.id
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : undefined
}

/**
 * Guard for the composer forms' JSON tabs (issue #20, `priorSignatures.ts`).
 *
 * The forms always sign with the connected wallet, so importing a document
 * that someone else signed necessarily discards that signature. This hook
 * remembers that it happened and withholds publishing until the user confirms.
 *
 * Why it is state and not derived from the JSON text: the import is applied to
 * form state as the user types, and the forms then rewrite the editor to an
 * **unsigned preview of the same document** (on switching to the Form tab, on
 * "Preview JSON", from the channel playlist picker). From then on the editor
 * shows no signatures while the imported content and id are still what would
 * be published, and the user can type into that preview. So unsigned text in
 * the editor is not evidence that anything was decided.
 *
 * What ends the guard, exhaustively:
 * - the user confirms (`setConfirmed`), for the current wallet only;
 * - `reset()`, which the forms call when their own state is reset (after a
 *   publish, or when the edited document changes);
 * - the wallet that signed the document is connected (nothing foreign left).
 *
 * A different *signed* document does not end it: it voids the confirmation
 * and adds its signatures to the list, and cannot shorten it.
 *
 * What deliberately does not: emptying the editor, unparseable text, and any
 * unsigned text. The hook cannot tell from text alone whether the form still
 * holds the import, so it fails closed. The cost is that deleting the
 * signatures by hand, or pasting an unrelated unsigned document over a signed
 * one, still needs the checkbox: one click, against a rule with no exceptions
 * to get wrong.
 */
export function useSignedImportGuard(walletDID: string | undefined) {
  const [imported, setImported] = useState<SignedImport | null>(null)

  const noteJsonText = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return
    }
    const signatures = extractPriorSignatures(parsed)
    const documentId = documentIdOf(parsed)
    // Unsigned text never ends the guard, whatever it says. This function
    // sees the editor text, not what the form did with it: the form applies a
    // paste only when it parses as its own document kind, so text naming a
    // different id may leave the signed import in form state untouched, and
    // an id edited and typed back is the same document again.
    if (signatures.length === 0) return
    const { signatures: rawSignatures, signature: rawLegacy } = parsed as {
      signatures?: unknown
      signature?: unknown
    }
    const fingerprint = JSON.stringify([documentId ?? null, rawSignatures ?? null, rawLegacy ?? null])
    setImported((prev) => {
      if (prev && prev.fingerprint === fingerprint) return prev
      // A new signed text voids the confirmation and *adds* its signatures to
      // those already noted; it never replaces them. Replacing would let text
      // the form did not apply (a playlist pasted into the channel form, or a
      // bare `{"signatures":[{"role":"feed"}]}`) swap a blocking entry for one
      // with nothing foreign in it while the form still holds the first import.
      const seen = new Set<string>()
      const merged = [...(prev?.signatures ?? []), ...signatures].filter((s) => {
        const key = JSON.stringify(s)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      return { signatures: merged, fingerprint, confirmedFor: null }
    })
  }, [])

  const foreign = useMemo(
    () => (imported ? foreignSignatures(imported.signatures, walletDID) : []),
    [imported, walletDID]
  )
  const confirmed = imported != null && imported.confirmedFor === (walletDID ?? '')

  const setConfirmed = useCallback(
    (next: boolean) =>
      setImported((prev) =>
        prev ? { ...prev, confirmedFor: next ? (walletDID ?? '') : null } : prev
      ),
    [walletDID]
  )

  const reset = useCallback(() => setImported(null), [])

  return {
    /** Signatures that would be discarded and are not the wallet's own or the feed's. */
    foreign,
    confirmed,
    setConfirmed,
    /** True while publishing must be refused. */
    blocked: foreign.length > 0 && !confirmed,
    noteJsonText,
    reset,
  }
}
