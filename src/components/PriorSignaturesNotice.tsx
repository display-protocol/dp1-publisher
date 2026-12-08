import { ShieldAlert } from 'lucide-react'
import { describePriorSignature, type PriorSignature } from '@/lib/priorSignatures'

type Kind = 'playlist' | 'channel'

/** The signatures at stake, one per line, keys in full: these are what the user is deciding about. */
export function PriorSignatureList({ signatures }: { signatures: PriorSignature[] }) {
  return (
    <ul className="space-y-1">
      {signatures.map((s, i) => (
        <li key={i} className="break-all font-mono text-xs text-foreground">
          {describePriorSignature(s)}
        </li>
      ))}
    </ul>
  )
}

/**
 * The deliberate act issue #20 asks for: a checkbox that names the keys being
 * discarded and the wallet replacing them. Callers keep signing disabled until
 * it is checked, and own when the confirmation lapses (text or wallet change).
 */
export function DiscardSignaturesConfirm({
  id,
  signatures,
  walletDID,
  kind,
  checked,
  onCheckedChange,
}: {
  id: string
  signatures: PriorSignature[]
  walletDID: string | undefined
  kind: Kind
  checked: boolean
  onCheckedChange: (next: boolean) => void
}) {
  const count = signatures.length
  return (
    <div className="space-y-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-4">
      <p className="flex items-start gap-2 text-sm font-medium text-foreground">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
        Signing with your wallet discards {count === 1 ? 'this signature' : `these ${count} signatures`}
      </p>
      <PriorSignatureList signatures={signatures} />
      <p className="text-xs leading-relaxed text-muted-foreground">
        {kind === 'channel'
          ? 'The channel will name your wallet as its publisher in place of the key above. A channel’s publisher is its owner and cannot be changed after publishing.'
          : 'Your wallet will be added as a curator and becomes an owner of the playlist. Keys listed above stay credited only if the document declares them as curators.'}
      </p>
      <label htmlFor={id} className="flex items-start gap-2 text-sm text-foreground">
        <input
          id={id}
          type="checkbox"
          className="mt-1"
          checked={checked}
          onChange={(e) => onCheckedChange(e.target.checked)}
        />
        <span>
          Discard {count === 1 ? 'it' : 'them'} and sign with my wallet
          {walletDID ? (
            <>
              {' '}
              <span className="break-all font-mono text-xs">{walletDID}</span>
            </>
          ) : null}
        </span>
      </label>
    </div>
  )
}

/**
 * Composer-form variant. The forms can only sign with the wallet, so the
 * choice here is confirm-or-leave; keeping the signatures means going to the
 * review page, which can send a signed document untouched.
 */
export function SignedImportNotice({
  id,
  signatures,
  walletDID,
  kind,
  checked,
  onCheckedChange,
}: {
  id: string
  signatures: PriorSignature[]
  walletDID: string | undefined
  kind: Kind
  checked: boolean
  onCheckedChange: (next: boolean) => void
}) {
  if (signatures.length === 0) return null
  return (
    <div className="space-y-3" data-testid="signed-import-notice">
      <p className="text-sm text-foreground">
        The {kind} you imported is already signed. The composer always signs with your wallet.
        To publish it under its existing signatures instead, use{' '}
        <a href="#/sign" className="underline underline-offset-4">
          Review &amp; sign
        </a>
        .
      </p>
      <DiscardSignaturesConfirm
        id={id}
        signatures={signatures}
        walletDID={walletDID}
        kind={kind}
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}
