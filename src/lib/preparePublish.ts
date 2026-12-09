/**
 * Single chokepoint between an authored document and the publish surface.
 *
 * All publish forms (Playlist, Channel) and both modes (create,
 * edit) end up needing the same core pipeline:
 *
 *   raw document → merge with base (edit only) → [strip extensions (playlist, off)] →
 *   ensure signer identity → validate → canonicalize once → derive wireBody from signedBytes
 *
 * Splitting this across 4 call sites was the source of the round-6 channel-edit
 * drift bug: signed payload built from `merged.publisher`, but the update body
 * built from `patchFields.publisher`. By computing **signedPayload and wireBody
 * together** here, that class of bug becomes impossible by construction —
 * callers cannot independently shape one without the other.
 */

import type { Channel, Playlist } from '@/types/dp1'
import {
  mergeChannelForPatch,
  mergePlaylistForPatch,
} from '@/lib/dp1Merge'
import { chainIdValidationErrors, selectPlaylistDpVersion } from '@/lib/dpVersion'
import {
  EXTENSIONS_UNKNOWN_MESSAGE,
  type ExtensionsState,
  isNonPublicVisibility,
  playlistExtensionFieldsPresent,
  stripPlaylistExtensionFields,
} from '@/lib/dp1ExtensionPolicy'
import {
  ensureChannelWalletPublisher,
  ensurePlaylistWalletCurator,
  normalizeChannelCurators,
} from '@/lib/dp1WalletSigner'
import { validateChannelFields } from '@/lib/channelValidation'
import { validateItemInlineManifest } from '@/lib/inlineManifestValidation'
import { validateItemContentRating } from '@/lib/contentRatingValidation'
import { playlistUnsignedPayloadForSigning } from '@/lib/playlistSignPayload'
import { channelUnsignedPayloadForSigning } from '@/lib/channelSignPayload'

/** Shape compatible with the `useToast` hook's `toast({...})` call. */
export interface ToastInput {
  title: string
  description: string
  variant?: 'destructive'
}

export interface PreparedDocument<T> {
  /**
   * Typed canonical document (after merge/strip/ensure). Mostly informational
   * for callers; the source of truth for both signing and wire is `signedBytes`.
   */
  signedPayload: T
  /**
   * The exact canonical JSON object that gets hashed for the signature
   * (output of `*UnsignedPayloadForSigning`). Pass directly to `signDocument`.
   * Always includes `id` and `created`.
   */
  signedBytes: Record<string, unknown>
  /**
   * What to send (caller adds `signatures`). Equals `signedBytes` exactly, on create and on edit alike,
   * so the body always matches the bytes the feed hashes to verify the signature.
   *
   * Edit used to omit `id` and `created`, which was right for PATCH: the id was in the URL and a partial
   * update never restated an immutable field. A replace is a whole document, and under PUT those
   * omissions are wrong twice over — the feed validates the submitted `id`, `slug` and `created` against
   * the stored resource, and both fields sit inside the signed payload, so dropping them from the wire
   * would leave the delivered bytes different from the signed ones and every signature would fail to
   * verify against what was actually sent.
   */
  wireBody: Record<string, unknown>
  /** Informational toasts the caller should show (e.g., "Wallet added as curator"). */
  toasts: ToastInput[]
}

export interface PrepareValidationFailure {
  validationErrors: string[]
}

export type PrepareResult<T> = PreparedDocument<T> | PrepareValidationFailure

// ----------------------------------------------------------------------------
// Playlist
// ----------------------------------------------------------------------------

export interface PreparePlaylistArgs {
  /** Document built from form state or parsed from imported JSON. */
  rawDocument: Playlist
  /** Connected wallet's DID (e.g., did:pkh:eip155:1:0x…). */
  walletDID: string
  /** The stored document to merge onto, for an edit/replace; omit for create. */
  base?: Playlist
  /** Drives extension-field stripping and curator auto-inject behavior; `unknown` refuses. */
  extensions: ExtensionsState
  /** Optional attribution: fills the injected curator's empty name. */
  walletName?: string
}

export function preparePlaylistForPublish(
  args: PreparePlaylistArgs
): PrepareResult<Playlist> {
  const { rawDocument, walletDID, base, extensions, walletName } = args
  const toasts: ToastInput[] = []

  // Step 0: the strip path below is only safe when the feed is *known* to have extensions off.
  if (extensions === 'unknown') return { validationErrors: [EXTENSIONS_UNKNOWN_MESSAGE] }
  const extensionsEnabled = extensions === 'on'

  // Step 1: merge with base (edit) or use raw verbatim (create).
  let merged: Playlist = base ? mergePlaylistForPatch(base, rawDocument) : rawDocument

  // Step 1b: create-only schema defaults. Must run after merge — injecting
  // dpVersion before merge would make mergePlaylistForPatch treat the default
  // as an intentional patch value and overwrite existing metadata on edit.
  if (!base) {
    merged = {
      ...merged,
      // An explicit dpVersion stands; an absent one follows the items (dpVersion.ts).
      dpVersion:
        typeof merged.dpVersion === 'string' && merged.dpVersion.trim() !== ''
          ? merged.dpVersion.trim()
          : selectPlaylistDpVersion(merged.items),
    }
  }

  // Step 1c: refuse to replace an extension-bearing document while extensions are off.
  //
  // Stripping is right for a create — it shapes a fresh payload to what a core-only feed validates. A
  // replace sends the *complete* document, so every stripped field is erased on the feed. That was
  // invisible under PATCH, where the feed merged a partial body and omissions survived untouched.
  //
  // `curators` makes it worse than data loss: it is the feed's owner set, a replace may not change it,
  // and step 3 below only re-adds the wallet when extensions are on. So the request either fails as an
  // owner change or, where the feed accepts it, silently drops fields the user never saw. Refusing is the
  // honest outcome — the alternative is signing a document that quietly discards someone's work.
  if (!extensionsEnabled && base) {
    // Read the STORED document, not the merged result. What a replace erases is whatever the feed holds
    // and the outgoing document omits, and the merge can hide that: an edit whose items replace the
    // stored ones drops their extension data from `merged` before this check ever sees it.
    const losing = playlistExtensionFieldsPresent(base)
    if (losing.length > 0) {
      return {
        validationErrors: [
          `This playlist uses extension fields (${losing.join(', ')}), and extensions are off for this ` +
            `session. Replacing it now would erase them, and dropping "curators" would change the owner ` +
            `the feed recorded. Enable extensions to edit this playlist.`,
        ],
      }
    }
  }

  // Step 1d: never strip a non-public `visibility` (§3.7 fails closed). Checked on the merged
  // document, so it covers a create and an edit that newly adds it; the replace check above only
  // sees what the feed already stores. The author removes the field to publish publicly.
  if (!extensionsEnabled && isNonPublicVisibility(merged.visibility)) {
    return {
      validationErrors: [
        `This playlist is marked visibility ${JSON.stringify(merged.visibility)}, and extensions are off ` +
          `for this session. Publishing it now would drop the field and make the playlist public. Enable ` +
          `extensions, or remove "visibility" from the document to publish it publicly.`,
      ],
    }
  }

  // Step 2: strip extension fields when extensions are off.
  let canonical: Playlist = extensionsEnabled
    ? merged
    : stripPlaylistExtensionFields(merged)

  // Step 3: ensure the connected wallet is declared as a curator. Only
  // meaningful when extensions are enabled — `curators[]` is an extension
  // field; with extensions off the feed doesn't read it.
  if (extensionsEnabled) {
    const ensured = ensurePlaylistWalletCurator(canonical, walletDID, walletName)
    canonical = ensured.playlist
    if (ensured.injected) {
      toasts.push({
        title: ensured.previousCount === 0 ? 'Curator auto-added' : 'Wallet added as curator',
        description:
          ensured.previousCount === 0
            ? 'No curators declared on the document — signing with your connected wallet as the curator.'
            : 'Document declares other curators; appending your connected wallet so the curator-role signature verifies.',
      })
    }
  }

  // Step 4: minimal post-merge validation. Schema-level validation already
  // happened upstream (parsePlaylistJson / form `required` attrs); this is a
  // defensive backstop for shapes that bypassed it.
  const validationErrors: string[] = []
  if (!canonical.title || typeof canonical.title !== 'string' || canonical.title.trim() === '') {
    validationErrors.push('Title is required.')
  }
  if (!Array.isArray(canonical.items)) {
    validationErrors.push('Items must be an array.')
  } else {
    // §3.6 inline manifests are the one item field the form never builds: they
    // arrive by paste or import and ride through form state untouched, so the
    // JSON-tab parser is not a chokepoint for them (paste in the JSON tab,
    // switch to the Form tab, publish — and that parser never runs). Checking
    // here instead covers every entry path at once.
    //
    // Running after the extension strip above is what gates this correctly:
    // with extensions off the field is already gone, and rejecting a document
    // over bytes we just discarded would be noise.
    //
    // Content-rating fields (dp1 extensions/content-rating) are the other item
    // fields the form never builds. They are not stripped in either mode —
    // they belong to a separate extension the feed does not yet validate —
    // so the shape check runs in both modes on exactly the bytes we sign.
    for (let i = 0; i < canonical.items.length; i++) {
      const manifestError = validateItemInlineManifest(canonical.items[i], i)
      if (manifestError) validationErrors.push(manifestError)
      const ratingError = validateItemContentRating(canonical.items[i], i)
      if (ratingError) validationErrors.push(ratingError)
    }
  }
  // DP-1 v1.2.0 §6 producer rule, which the feed's schema cannot check: a playlist declaring
  // ≥ 1.2.0 must name the network of every evm contract. Runs on the merged document, so it also
  // catches an edit that adds a legacy item to a 1.2.0 playlist.
  validationErrors.push(...chainIdValidationErrors(canonical))
  if (validationErrors.length) return { validationErrors }

  // Step 5: canonicalize ONCE. `playlistUnsignedPayloadForSigning` is the
  // single source of truth for the exact bytes the feed will hash. wireBody is that same object, so it
  // cannot drift from what was signed.
  const signedBytes = playlistUnsignedPayloadForSigning(canonical)

  // The signer defaults the slug (generateSlug) when the document lacks one —
  // the review-and-sign paste path never runs the form's slug generation.
  // Mirror the resolved slug back onto the typed document so the review
  // summary shows the final feed URL, and tell the user when we filled it in.
  const resolvedSlug = signedBytes.slug
  if (typeof resolvedSlug === 'string') {
    if (!canonical.slug?.trim()) {
      toasts.push({
        title: 'Slug set automatically',
        description: `This playlist will publish as "${resolvedSlug}". Future updates keep the same URL.`,
      })
    }
    canonical = { ...canonical, slug: resolvedSlug }
  }

  const wireBody: Record<string, unknown> = { ...signedBytes }
  return { signedPayload: canonical, signedBytes, wireBody, toasts }
}

// ----------------------------------------------------------------------------
// Channel
// ----------------------------------------------------------------------------

export interface PrepareChannelArgs {
  rawDocument: Channel
  walletDID: string
  base?: Channel
  /** Optional attribution: publisher name fallback when the document has none. */
  walletName?: string
}

export function prepareChannelForPublish(
  args: PrepareChannelArgs
): PrepareResult<Channel> {
  const { rawDocument, walletDID, base, walletName } = args
  const toasts: ToastInput[] = []

  // Step 1: merge or pass through.
  let merged: Channel = base ? mergeChannelForPatch(base, rawDocument) : rawDocument

  // Step 1b: create-only schema defaults (same rationale as playlist dpVersion).
  if (!base) {
    merged = {
      ...merged,
      version:
        typeof merged.version === 'string' && merged.version.trim() !== ''
          ? merged.version.trim()
          : '1.0.0',
    }
  }

  // Step 2: ensure publisher.key matches the connected wallet. Channel has a
  // single publisher (vs. playlist's curator array), so the right behavior is
  // replace the key, preserve the name/url.
  const ensured = ensureChannelWalletPublisher(merged, walletDID, walletName)
  merged = ensured.channel
  merged = normalizeChannelCurators(merged)
  if (ensured.updated) {
    toasts.push({
      title: ensured.previousKey ? 'Publisher key updated' : 'Publisher added',
      description: ensured.previousKey
        ? `Publisher key set to your connected wallet (was ${ensured.previousKey.slice(0, 32)}…).`
        : 'No publisher declared — using your connected wallet as publisher. Add a publisher name in the Form tab.',
    })
  }

  // Step 3: validate the merged document (covers field rules and JSON-import
  // shape errors uniformly).
  const fieldErrors = validateChannelFields(merged)
  if (fieldErrors.length > 0) {
    return { validationErrors: fieldErrors.map((e) => e.message) }
  }

  // Step 4: canonicalize ONCE. `channelUnsignedPayloadForSigning` is the
  // single source of truth for the exact bytes the feed will hash (slug
  // auto-generation, default version, entity URL normalization, blank
  // stripping all live there). wireBody is that same object, so it cannot drift from what was signed.
  let signedBytes: Record<string, unknown>
  try {
    signedBytes = channelUnsignedPayloadForSigning(merged)
  } catch (e) {
    return {
      validationErrors: [
        e instanceof Error ? e.message : 'Channel could not be canonicalized for signing.',
      ],
    }
  }
  const wireBody: Record<string, unknown> = { ...signedBytes }
  return { signedPayload: merged, signedBytes, wireBody, toasts }
}

// ----------------------------------------------------------------------------
// Playlist group
// ----------------------------------------------------------------------------

