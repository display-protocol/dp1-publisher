import { useEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useWalletClient } from 'wagmi';
import { getAddress } from 'viem';
import { ArrowLeft, PenLine, Send, ShieldAlert } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Toaster } from '@/components/ui/toaster';
import { useToast } from '@/hooks/use-toast';
import { useDp1Extensions } from '@/context/Dp1ExtensionsContext';
import JsonFileDropZone from './JsonFileDropZone';
import WalletConnect from './WalletConnect';
import PostPublishPanel, { type PostPublishMode } from './PostPublishPanel';
import {
  DiscardSignaturesConfirm,
  PriorSignatureList,
} from './PriorSignaturesNotice';
import {
  describeReviewDocument,
  hasUnnamedWalletEntity,
  parseReviewDocument,
  type ReviewedDp1Document,
} from '@/lib/reviewDocument';
import {
  prepareChannelForPublish,
  preparePlaylistForPublish,
  type PrepareResult,
  type ToastInput,
} from '@/lib/preparePublish';
import {
  EXTENSIONS_UNKNOWN_MESSAGE,
  type ExtensionsState,
} from '@/lib/dp1ExtensionPolicy';
import { ethereumAddressToDIDPKH, signDocument } from '@/lib/signing';
import { buildReplaceIntent } from '@/lib/replaceIntent';
import {
  describePriorSignature,
  foreignSignatures,
  publishAsSignedProblems,
  type PriorSignature,
} from '@/lib/priorSignatures';
import {
  isWalletAuthorizedToOverwrite,
  wrongWalletForOverwriteMessage,
} from '@/lib/overwriteAuth';
import {
  FeedAPIError,
  feedChannelResourceUrl,
  feedPlaylistResourceUrl,
  friendlyPublishError,
  getChannel,
  getPlaylist,
  replaceChannel,
  replacePlaylist,
  publishChannel,
  publishPlaylist,
  publishSignedDocument,
} from '@/lib/api';
import type { Channel, Playlist } from '@/types/dp1';

type PreparedState =
  | { status: 'idle' }
  | { status: 'preparing' }
  /** Signing must not proceed (wrong wallet for overwrite, validation failure). */
  | { status: 'blocked'; message: string }
  | {
      status: 'ready';
      /**
       * The post-pipeline document (merged with the feed base on updates,
       * extension-stripped, wallet identity ensured) — what the signature
       * actually covers. The review summary MUST render from this, not from
       * the paste: on updates, `merge*ForPatch` resurrects fields the paste
       * omits (dynamicQuery, curators, …), and a summary of the pasted text
       * would misstate what is being attested.
       */
      signed: ReviewedDp1Document;
      signedBytes: Record<string, unknown>;
      wireBody: Record<string, unknown>;
      mode: PostPublishMode;
      /** What the pipeline adjusted beyond the pasted document (identity injection etc.). */
      receipts: ToastInput[];
      /**
       * The exact editor text these bytes were derived from. The page promises
       * that you sign what you read, and everything upstream of this state is
       * asynchronous: the editor feeds a 400 ms debounce, and the prepare
       * effect then awaits a feed GET. Without an identity check at the sign
       * boundary, edits made inside either window leave `prepared` holding the
       * previous document while the editor shows the new one, and the click
       * signs what is no longer on screen. Compare this against the live
       * editor text rather than trusting timing.
       */
      sourceText: string;
      /** The attribution name these bytes were derived from — same gate as `sourceText`. */
      sourceName: string;
    }
  /**
   * An already-signed document cleared to be sent exactly as pasted (issue
   * #20). Deliberately carries no prepared bytes: nothing is derived from the
   * paste on this path, and `sourceText` itself is the request body. The same
   * sign-what-you-read gate applies, against the live editor text.
   */
  | {
      status: 'readyAsSigned';
      kind: ReviewedDp1Document['kind'];
      sourceText: string;
    };

/** How a document that someone else already signed should be handled. */
type SignedDocumentChoice = 'as-signed' | 'resign';

const NO_SIGNATURES: PriorSignature[] = [];

interface PublishedDoc {
  kind: ReviewedDp1Document['kind'];
  feedUrl: string;
  title: string;
  mode: PostPublishMode;
  receipts: ToastInput[];
  /** False for a publish-as-signed: the document belongs to its signers. */
  ownedByWallet: boolean;
}

/**
 * Fetch the current feed version of the document, if any. 404 → undefined
 * (normal create). Other errors are swallowed like the forms' preflight —
 * the POST will surface whatever is actually wrong, so a transient feed blip
 * doesn't false-block the page.
 */
async function preflightExisting(
  reviewed: ReviewedDp1Document
): Promise<Playlist | Channel | undefined> {
  const id = reviewed.document.id;
  if (!id) return undefined;
  try {
    if (reviewed.kind === 'playlist') return await getPlaylist(id);
    return await getChannel(id);
  } catch (e) {
    if (e instanceof FeedAPIError && e.status === 404) return undefined;
    return undefined;
  }
}

type PreparedOk = {
  signed: ReviewedDp1Document;
  signedBytes: Record<string, unknown>;
  wireBody: Record<string, unknown>;
  toasts: ToastInput[];
};

/**
 * Kind-dispatch into the shared publish pipeline. Returns the post-pipeline
 * document re-wrapped with its kind so callers get a typed
 * `ReviewedDp1Document` for summarizing/publishing without casts.
 */
function prepareReviewed(
  reviewed: ReviewedDp1Document,
  walletDID: string,
  base: Playlist | Channel | undefined,
  extensions: ExtensionsState,
  walletName: string
): PreparedOk | { validationErrors: string[] } {
  const ok = <T,>(
    r: PrepareResult<T>,
    wrap: (payload: T) => ReviewedDp1Document
  ): PreparedOk | { validationErrors: string[] } =>
    'validationErrors' in r
      ? r
      : {
          signed: wrap(r.signedPayload),
          signedBytes: r.signedBytes,
          wireBody: r.wireBody,
          toasts: r.toasts,
        };

  if (reviewed.kind === 'playlist') {
    return ok(
      preparePlaylistForPublish({
        rawDocument: reviewed.document,
        walletDID,
        base: base as Playlist | undefined,
        extensions,
        walletName,
      }),
      (p) => ({ kind: 'playlist', document: p })
    );
  }
  return ok(
    prepareChannelForPublish({
      rawDocument: reviewed.document,
      walletDID,
      base: base as Channel | undefined,
      walletName,
    }),
    (c) => ({ kind: 'channel', document: c })
  );
}

const OVERWRITE_NOUN = {
  playlist: 'playlist',
  channel: 'channel',
} as const;

/**
 * Review-and-sign page (`#/sign`): paste or drop an already-composed DP-1
 * document, see in plain language what a wallet signature over it means, then
 * sign and publish through the same `preparePublish` chokepoint the forms use.
 *
 * Prototype for the direction proposed in issue #10 — composition happens in
 * ff-cli / agents; the web surface's job is a trustworthy signing ceremony.
 * The forms remain untouched alongside this page.
 */
/** Last attribution name that actually published, recalled across visits. */
const ATTRIBUTION_NAME_STORAGE_KEY = 'dp1-publisher.attribution-name';

export default function ReviewAndSign() {
  const { isConnected, address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { extensionsEnabled, extensionsState, extensionsLoading } =
    useDp1Extensions();
  const { toast } = useToast();

  const [jsonText, setJsonText] = useState('');
  // Prefilled from the last successful publish: the attribution name is
  // near-constant per person, and an easy-to-skip empty field here signs an
  // unnamed identity into the document (see hasUnnamedWalletEntity).
  const [signerName, setSignerName] = useState(() => {
    try {
      return window.localStorage.getItem(ATTRIBUTION_NAME_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [prepared, setPrepared] = useState<PreparedState>({ status: 'idle' });
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishedDoc, setPublishedDoc] = useState<PublishedDoc | null>(null);
  /** Stale-async guard: only the latest preflight/prepare run may set state. */
  const prepareTokenRef = useRef(0);
  // Keeping what is already signed is the default; throwing a signature away
  // has to be chosen (issue #20). The choice is remembered against the set of
  // signers it was made for (`foreignKey`), so a document from a different
  // signer opens on the default again instead of inheriting "re-sign".
  const [resignChosenFor, setResignChosenFor] = useState<string | null>(null);
  /** The (wallet, text) pair the discard was confirmed for; see `discardKey`. */
  const [discardConfirmedFor, setDiscardConfirmedFor] = useState<string | null>(
    null
  );

  // Debounced copy of the editor text. Parsing regenerates fallback uuids and
  // the prepare effect hits the feed with a GET — neither should run per
  // keystroke, only when the user pauses.
  const [settledJsonText, setSettledJsonText] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSettledJsonText(jsonText), 400);
    return () => window.clearTimeout(t);
  }, [jsonText]);

  // The attribution name lands inside the signed bytes, so it rides the same
  // debounce → prepare → staleness gate as the document text.
  const [settledSignerName, setSettledSignerName] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSettledSignerName(signerName), 400);
    return () => window.clearTimeout(t);
  }, [signerName]);

  const parseResult = useMemo(() => {
    const trimmed = settledJsonText.trim();
    if (!trimmed) return null;
    // Unknown is not off: say so instead of the "extensions are off" refusals.
    if (extensionsState === 'unknown') {
      return { error: EXTENSIONS_UNKNOWN_MESSAGE };
    }
    return parseReviewDocument(trimmed, { extensionsEnabled });
  }, [settledJsonText, extensionsEnabled, extensionsState]);

  const reviewed = parseResult && 'doc' in parseResult ? parseResult.doc : null;
  const rawParsed = parseResult && 'doc' in parseResult ? parseResult.raw : null;
  const priorSignatures =
    parseResult && 'doc' in parseResult
      ? parseResult.priorSignatures
      : NO_SIGNATURES;

  const walletDID = address
    ? ethereumAddressToDIDPKH(getAddress(address))
    : undefined;
  // Signatures whose loss would change who the document speaks for. Empty for
  // an unsigned paste and for one carrying only this wallet's own signature
  // (plus the feed's), which then takes the ordinary sign-and-publish path.
  const foreign = useMemo(
    () => foreignSignatures(priorSignatures, walletDID),
    [priorSignatures, walletDID]
  );
  const foreignKey = foreign.map(describePriorSignature).join('\n');
  const signedDocumentChoice: SignedDocumentChoice =
    resignChosenFor !== null && resignChosenFor === foreignKey
      ? 'resign'
      : 'as-signed';
  const asSigned = foreign.length > 0 && signedDocumentChoice === 'as-signed';
  // With no wallet connected nothing can be recognized as the user's own, so
  // their own did:pkh signature reads as foreign. Offer the connection rather
  // than leaving "discard" as the only way to reach the wallet flow.
  const maybeOwnWallet =
    !isConnected &&
    asSigned &&
    foreign.some((s) => s.kid?.startsWith('did:pkh:eip155:') ?? false);
  // The discard confirmation is bound to the exact text and wallet it was
  // given for. Editing the document or switching account changes this key, so
  // the confirmation lapses by construction instead of by a reset someone has
  // to remember to wire up.
  const discardKey = `${walletDID ?? ''}\n${jsonText}`;
  const discardConfirmed =
    foreign.length === 0 || discardConfirmedFor === discardKey;

  // True while the editor holds text the pipeline has not caught up with. Both
  // `reviewed` and `prepared` are derived from `settledJsonText`, so during
  // this window every rendered summary describes the *previous* document.
  const settling =
    jsonText !== settledJsonText || signerName !== settledSignerName;

  // Signing is allowed only against the text on screen. See `sourceText`.
  const signable =
    prepared.status === 'ready' &&
    prepared.sourceText === jsonText &&
    prepared.sourceName === signerName;

  // Non-blocking nudge: the prepared bytes would sign the connected wallet
  // in as an entity with an empty display name and the attribution field is
  // blank. Spec-legal (display-protocol/dp1#42) — signing stays enabled —
  // but easy to do by accident, so say it before the wallet prompt.
  const unnamedWalletIdentity =
    signable &&
    !asSigned &&
    !signerName.trim() &&
    !!walletDID &&
    hasUnnamedWalletEntity(prepared.signed, walletDID);

  const publishableAsSigned =
    asSigned &&
    prepared.status === 'readyAsSigned' &&
    prepared.sourceText === jsonText;

  // Once the pipeline has run, summarize what will actually be signed (merged
  // base + injected identity); before that, preview the parsed paste. While
  // settling, show nothing rather than a summary of superseded text.
  // As signed, nothing is derived: the paste itself is what gets published.
  const summarySource = settling
    ? null
    : signable && !asSigned
      ? prepared.signed
      : reviewed;
  const summary = useMemo(
    () =>
      summarySource
        ? describeReviewDocument(
            summarySource,
            asSigned ? { signers: priorSignatures } : undefined
          )
        : null,
    [summarySource, asSigned, priorSignatures]
  );

  // Preflight + prepare as soon as we have both a valid document and a wallet.
  // This is what makes the page a *review* surface: identity injection and
  // create-vs-overwrite mode are computed and shown before the user is asked
  // to sign, instead of flashing past in toasts afterwards.
  useEffect(() => {
    const token = ++prepareTokenRef.current;
    if (!reviewed || !rawParsed) {
      setPrepared({ status: 'idle' });
      return;
    }
    if (asSigned) {
      // No wallet on this path, and no pipeline: the checks below only decide
      // whether the untouched paste is worth sending.
      const problems = publishAsSignedProblems(rawParsed, reviewed.kind);
      if (problems.length > 0) {
        setPrepared({
          status: 'blocked',
          message: `This ${reviewed.kind} cannot be published as signed. ${problems.join(' ')}`,
        });
        return;
      }
      setPrepared({ status: 'preparing' });
      (async () => {
        const existing = await preflightExisting(reviewed);
        if (token !== prepareTokenRef.current) return;
        if (existing) {
          // A replace is a PUT carrying an `authorization` intent signed by a
          // stored owner at request time. The owner's key is not here, so the
          // honest answer is to refuse rather than POST into a conflict.
          setPrepared({
            status: 'blocked',
            message:
              `A ${reviewed.kind} with this id is already on the feed, so it cannot be published as signed. ` +
              `Replacing it needs a fresh authorization signed by its owner's key at the time of the update. ` +
              `If the owner is your wallet, connect it and this page will sign the update; ` +
              `otherwise the owner has to send it with their own tooling.`,
          });
          return;
        }
        setPrepared({
          status: 'readyAsSigned',
          kind: reviewed.kind,
          sourceText: settledJsonText,
        });
      })();
      return;
    }
    if (!address) {
      setPrepared({ status: 'idle' });
      return;
    }
    setPrepared({ status: 'preparing' });
    (async () => {
      const walletDID = ethereumAddressToDIDPKH(getAddress(address));
      const base = await preflightExisting(reviewed);
      if (token !== prepareTokenRef.current) return;
      if (base) {
        const role = reviewed.kind === 'channel' ? 'publisher' : 'curator';
        if (!isWalletAuthorizedToOverwrite(base, role, walletDID)) {
          setPrepared({
            status: 'blocked',
            message: wrongWalletForOverwriteMessage(
              OVERWRITE_NOUN[reviewed.kind]
            ),
          });
          return;
        }
      }
      const prep = prepareReviewed(
        reviewed,
        walletDID,
        base,
        extensionsState,
        settledSignerName
      );
      if (token !== prepareTokenRef.current) return;
      if ('validationErrors' in prep) {
        setPrepared({ status: 'blocked', message: prep.validationErrors[0] });
        return;
      }
      setPrepared({
        status: 'ready',
        signed: prep.signed,
        signedBytes: prep.signedBytes,
        wireBody: prep.wireBody,
        mode: base ? 'update' : 'create',
        receipts: prep.toasts,
        // `reviewed` is parsed from `settledJsonText`, so that is the text
        // these bytes attest to.
        sourceText: settledJsonText,
        sourceName: settledSignerName,
      });
    })();
  }, [
    reviewed,
    rawParsed,
    asSigned,
    settledJsonText,
    settledSignerName,
    address,
    extensionsState,
  ]);

  const handlePublishAsSigned = async () => {
    // Same sign-what-you-read gate as the wallet path, with the mode checked
    // too: a stale `readyAsSigned` must not publish after the user has chosen
    // to re-sign instead.
    if (
      !asSigned ||
      prepared.status !== 'readyAsSigned' ||
      prepared.sourceText !== jsonText
    )
      return;
    const { kind, sourceText } = prepared;
    const signers = priorSignatures.map(describePriorSignature).join('; ');
    setIsPublishing(true);
    try {
      const result = await publishSignedDocument(kind, sourceText);
      const ref = result.slug?.trim() || result.id || '';
      setPublishedDoc({
        kind,
        feedUrl:
          kind === 'playlist'
            ? feedPlaylistResourceUrl(ref)
            : feedChannelResourceUrl(ref),
        title: result.title?.trim() || `Untitled ${kind}`,
        mode: 'create',
        ownedByWallet: false,
        receipts: [
          {
            title: 'Published as signed',
            description: `Sent exactly as pasted, under the signatures it already carried (${signers}). Your wallet did not sign and was not added.`,
          },
        ],
      });
    } catch (error) {
      console.error('Publish-as-signed failed:', error);
      // Not `friendlyPublishError`: its advice is about the connected wallet,
      // which plays no part here. The feed's own reason is the useful one.
      toast({
        title: 'Publish failed',
        description: `The feed did not accept this ${kind} as signed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
        variant: 'destructive',
      });
    } finally {
      setIsPublishing(false);
    }
  };

  const handleSignAndPublish = async () => {
    if (!walletClient || !address || prepared.status !== 'ready') return;
    // Refuse to sign bytes the editor has already moved past. The button is
    // disabled in this state, so reaching here means the text changed between
    // render and click; failing closed is the only safe answer on a page whose
    // promise is that the signature covers what was read.
    if (prepared.sourceText !== jsonText || prepared.sourceName !== signerName)
      return;
    // Issue #20: never re-sign over someone else's signature without the
    // confirmation for this exact text and wallet. The button is disabled
    // without it; this is the fail-closed backstop.
    if (asSigned || !discardConfirmed) return;
    // Everything below reads from `prepared` only — the signed pair
    // (bytes ↔ document identity) stays atomic even if the editor text
    // changes mid-flight.
    const signed = prepared.signed;
    setIsPublishing(true);
    try {
      const role = signed.kind === 'channel' ? 'publisher' : 'curator';
      const signature = await signDocument(
        prepared.signedBytes,
        walletClient,
        role
      );
      const body = { ...prepared.wireBody, signatures: [signature] };
      const isUpdate = prepared.mode === 'update';
      const id = signed.document.id ?? '';

      let feedUrl: string;
      let title: string;
      if (signed.kind === 'playlist') {
        const result = isUpdate
          ? await replacePlaylist(
              id,
              body,
              await buildReplaceIntent({
                type: 'playlist',
                document: body,
                walletClient,
                role: 'curator',
                onIntentRefresh: () =>
                  toast({
                    title: 'Confirm once more',
                    description:
                      'The authorization aged out while waiting for your wallet, so it has been refreshed. Your document signature is unchanged.',
                  }),
              })
            )
          : await publishPlaylist(body as unknown as Playlist);
        feedUrl = feedPlaylistResourceUrl(
          result.slug?.trim() || result.id || ''
        );
        title = result.title?.trim() || 'Untitled playlist';
      } else {
        const result = isUpdate
          ? await replaceChannel(
              id,
              body,
              await buildReplaceIntent({
                type: 'channel',
                document: body,
                walletClient,
                role: 'publisher',
                onIntentRefresh: () =>
                  toast({
                    title: 'Confirm once more',
                    description:
                      'The authorization aged out while waiting for your wallet, so it has been refreshed. Your document signature is unchanged.',
                  }),
              })
            )
          : await publishChannel(body as unknown as Channel);
        feedUrl = feedChannelResourceUrl(
          result.slug?.trim() || result.id || ''
        );
        title = result.title?.trim() || 'Untitled channel';
      }

      setPublishedDoc({
        kind: signed.kind,
        feedUrl,
        title,
        mode: prepared.mode,
        receipts: prepared.receipts,
        ownedByWallet: true,
      });
      // Remember only names that published: a value abandoned mid-edit never
      // becomes the prefill. Clearing the field and publishing forgets it.
      try {
        window.localStorage.setItem(
          ATTRIBUTION_NAME_STORAGE_KEY,
          signerName.trim()
        );
      } catch {
        // Storage unavailable (private mode etc.) — recall is best-effort.
      }
    } catch (error) {
      console.error('Sign-and-publish failed:', error);
      toast({
        title: prepared.mode === 'update' ? 'Update failed' : 'Publish failed',
        description: friendlyPublishError(error, signed.kind, prepared.mode),
        variant: 'destructive',
      });
    } finally {
      setIsPublishing(false);
    }
  };

  const resetForAnother = () => {
    setJsonText('');
    setSettledJsonText('');
    setPublishedDoc(null);
    setPrepared({ status: 'idle' });
    setResignChosenFor(null);
    setDiscardConfirmedFor(null);
  };

  return (
    <>
      <div className="relative mx-auto max-w-3xl px-5 py-14 sm:px-8 sm:py-20">
        <header className="mb-10 flex flex-col gap-8 sm:mb-12 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-4">
            <p className="section-label">Display Protocol</p>
            <div className="space-y-3">
              <h1 className="font-display text-[2rem] font-normal leading-[1.15] tracking-tight text-foreground sm:text-4xl">
                Review &amp; sign
              </h1>
              <p className="max-w-sm text-[15px] leading-relaxed text-muted-foreground">
                Paste a DP-1 document prepared by your tools, review what your
                signature will mean, then sign with your wallet and publish. A
                document that is already signed can be published as it is.
              </p>
              <a
                href="#/"
                className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                Back to the composer dashboard
              </a>
              {extensionsLoading ? (
                <p className="text-xs text-muted-foreground">
                  Checking feed extension settings…
                </p>
              ) : null}
            </div>
          </div>
          {isConnected ? (
            <div className="shrink-0 sm:pt-1">
              <WalletConnect />
            </div>
          ) : null}
        </header>

        {publishedDoc ? (
          <PostPublishPanel
            kind={publishedDoc.kind}
            mode={publishedDoc.mode}
            feedUrl={publishedDoc.feedUrl}
            title={publishedDoc.title}
            ownedByWallet={publishedDoc.ownedByWallet}
            receipts={publishedDoc.receipts.map((r) => ({
              title: r.title,
              description: r.description,
            }))}
            onPublishAnother={resetForAnother}
            onViewPublished={() => {
              window.location.hash = '#/';
            }}
          />
        ) : (
          <div className="space-y-8">
            <Card className="border-border/50">
              <CardHeader className="space-y-2 pb-4">
                <CardTitle className="font-display text-xl font-normal tracking-tight">
                  1. Document
                </CardTitle>
                <CardDescription className="text-[15px]">
                  Drop or paste the playlist or channel JSON your tools
                  produced. If it is already signed by another key, you choose
                  below whether to publish it as signed or replace those
                  signatures with your wallet’s.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <JsonFileDropZone
                  value={jsonText}
                  onChange={setJsonText}
                  rows={10}
                />
                {/* The name is written into the document, so it has no place
                    on a path that must not change a byte. */}
                <div className={asSigned ? 'hidden' : 'mt-4 space-y-1.5'}>
                  <label
                    htmlFor="signer-attribution-name"
                    className="text-sm font-medium text-foreground"
                  >
                    Attribution name{' '}
                    <span className="text-muted-foreground">(optional)</span>
                  </label>
                  <Input
                    id="signer-attribution-name"
                    value={signerName}
                    onChange={(e) => setSignerName(e.target.value)}
                    placeholder="Shown next to your wallet on the published document"
                    autoComplete="name"
                  />
                  <p className="text-xs text-muted-foreground">
                    Fills the empty name when your wallet is added as curator or
                    publisher. Names already declared in the document are kept.
                  </p>
                  {unnamedWalletIdentity ? (
                    <p
                      className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-500"
                      data-testid="unnamed-identity-hint"
                    >
                      <ShieldAlert
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden
                      />
                      This will publish your wallet as an unnamed{' '}
                      {prepared.status === 'ready' &&
                      prepared.signed.kind === 'channel'
                        ? 'publisher'
                        : 'curator'}
                      . Valid, but add a name above if you want to be credited.
                    </p>
                  ) : null}
                </div>
                {parseResult && 'error' in parseResult ? (
                  <p className="mt-3 flex items-start gap-2 text-sm text-destructive">
                    <ShieldAlert
                      className="mt-0.5 size-4 shrink-0"
                      aria-hidden
                    />
                    {parseResult.error}
                  </p>
                ) : null}
              </CardContent>
            </Card>

            {summary ? (
              <Card className="border-border/50">
                <CardHeader className="space-y-2 pb-4">
                  <p className="section-label">{summary.kindLabel}</p>
                  <CardTitle className="font-display text-xl font-normal tracking-tight">
                    {asSigned
                      ? '2. What you are publishing'
                      : '2. What you are signing'}
                  </CardTitle>
                  <CardDescription className="text-[15px]">
                    “{summary.title}”
                  </CardDescription>
                  {prepared.status === 'ready' && prepared.mode === 'update' ? (
                    <CardDescription className="text-[13px]">
                      This summary shows the merged result: the version already
                      on the feed, updated with your pasted changes.
                    </CardDescription>
                  ) : null}
                </CardHeader>
                <CardContent className="space-y-6">
                  {summary.identity.length > 0 ? (
                    <div className="rounded-md border border-border/60 bg-muted/30 px-3 py-2">
                      {summary.identity.map((line) => (
                        <p
                          key={line}
                          className="font-mono text-xs text-muted-foreground"
                        >
                          {line}
                        </p>
                      ))}
                    </div>
                  ) : null}

                  <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
                    {summary.facts.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>

                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      {summary.coversHeading}
                    </p>
                    <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
                      {summary.covers.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      What can change afterwards
                    </p>
                    <ul className="list-disc space-y-1.5 pl-5 text-sm text-foreground">
                      {summary.canChangeAfter.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {/* `settling` keeps this card mounted through the debounce so the
                withdrawn Sign button reads as "not yet" rather than vanishing. */}
            {summary || settling ? (
              <Card className="border-border/50">
                <CardHeader className="space-y-2 pb-4">
                  <CardTitle className="font-display text-xl font-normal tracking-tight">
                    {asSigned ? '3. Publish' : <>3. Sign &amp; publish</>}
                  </CardTitle>
                  {!isConnected && !asSigned ? (
                    <CardDescription className="text-[15px]">
                      Connect an Ethereum mainnet wallet to continue. No API
                      keys — only your signature.
                    </CardDescription>
                  ) : null}
                </CardHeader>
                <CardContent className="space-y-5">
                  {foreign.length > 0 && !settling ? (
                    <fieldset
                      className="space-y-3 rounded-lg border border-border/60 bg-muted/30 p-4"
                      data-testid="signed-document-choice"
                    >
                      <legend className="px-1 text-sm font-medium text-foreground">
                        This document is already signed
                      </legend>
                      <PriorSignatureList signatures={foreign} />
                      <label className="flex items-start gap-2 text-sm text-foreground">
                        <input
                          type="radio"
                          name="signed-document-choice"
                          className="mt-1"
                          checked={signedDocumentChoice === 'as-signed'}
                          onChange={() => setResignChosenFor(null)}
                        />
                        <span>
                          Publish as signed
                          <span className="block text-xs text-muted-foreground">
                            Sent untouched. It keeps these signatures and the
                            identity behind them. No wallet needed.
                          </span>
                        </span>
                      </label>
                      <label className="flex items-start gap-2 text-sm text-foreground">
                        <input
                          type="radio"
                          name="signed-document-choice"
                          className="mt-1"
                          checked={signedDocumentChoice === 'resign'}
                          onChange={() => setResignChosenFor(foreignKey)}
                        />
                        <span>
                          Discard these signatures and sign with my wallet
                          <span className="block text-xs text-muted-foreground">
                            Publishes under your wallet’s identity instead. You
                            confirm before signing.
                          </span>
                        </span>
                      </label>
                      {maybeOwnWallet ? (
                        <div
                          className="space-y-2 border-t border-border/60 pt-3"
                          data-testid="own-wallet-hint"
                        >
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            If one of these keys is your own wallet, connect it:
                            the page will then treat the signature as yours and
                            let you sign an update.
                          </p>
                          <WalletConnect />
                        </div>
                      ) : null}
                    </fieldset>
                  ) : null}
                  {asSigned ? (
                    settling ? (
                      <p className="text-sm text-muted-foreground">
                        Reading your edits…
                      </p>
                    ) : prepared.status === 'preparing' ? (
                      <p className="text-sm text-muted-foreground">
                        Checking the feed…
                      </p>
                    ) : prepared.status === 'blocked' ? (
                      <p className="flex items-start gap-2 text-sm text-destructive">
                        <ShieldAlert
                          className="mt-0.5 size-4 shrink-0"
                          aria-hidden
                        />
                        {prepared.message}
                      </p>
                    ) : publishableAsSigned ? (
                      <Button
                        type="button"
                        onClick={handlePublishAsSigned}
                        disabled={isPublishing}
                        className="gap-2 rounded-full"
                      >
                        <Send className="size-4" aria-hidden />
                        {isPublishing ? 'Publishing…' : 'Publish as signed'}
                      </Button>
                    ) : null
                  ) : !isConnected ? (
                    <div className="flex justify-center py-2">
                      <WalletConnect />
                    </div>
                  ) : settling ? (
                    <p className="text-sm text-muted-foreground">
                      Reading your edits…
                    </p>
                  ) : prepared.status === 'preparing' ? (
                    <p className="text-sm text-muted-foreground">
                      Checking the feed and preparing the exact bytes you will
                      sign…
                    </p>
                  ) : prepared.status === 'blocked' ? (
                    <p className="flex items-start gap-2 text-sm text-destructive">
                      <ShieldAlert
                        className="mt-0.5 size-4 shrink-0"
                        aria-hidden
                      />
                      {prepared.message}
                    </p>
                  ) : signable && prepared.status === 'ready' ? (
                    <>
                      {prepared.mode === 'update' ? (
                        <p className="text-sm text-foreground">
                          A document with this id already exists on the feed and
                          was signed by this wallet — publishing will{' '}
                          <strong>replace</strong> it.
                        </p>
                      ) : null}
                      {prepared.receipts.length > 0 ? (
                        <div className="rounded-lg border border-border/60 bg-muted/30 p-4">
                          <p className="mb-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                            Adjustments applied before signing
                          </p>
                          <ul className="space-y-3">
                            {prepared.receipts.map((r, i) => (
                              <li key={i} className="space-y-0.5">
                                <p className="text-sm font-medium text-foreground">
                                  {r.title}
                                </p>
                                <p className="text-xs leading-relaxed text-muted-foreground">
                                  {r.description}
                                </p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {foreign.length > 0 ? (
                        <DiscardSignaturesConfirm
                          id="review-discard-signatures"
                          signatures={foreign}
                          walletDID={walletDID}
                          kind={prepared.signed.kind}
                          checked={discardConfirmed}
                          onCheckedChange={(next) =>
                            setDiscardConfirmedFor(next ? discardKey : null)
                          }
                        />
                      ) : null}
                      <Button
                        type="button"
                        onClick={handleSignAndPublish}
                        disabled={isPublishing || !signable || !discardConfirmed}
                        className="gap-2 rounded-full"
                      >
                        <PenLine className="size-4" aria-hidden />
                        {isPublishing
                          ? 'Waiting for wallet…'
                          : prepared.mode === 'update'
                            ? 'Sign & replace on feed'
                            : 'Sign & publish'}
                      </Button>
                    </>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </div>
        )}
      </div>
      <Toaster />
    </>
  );
}
