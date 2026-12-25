import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, MinusCircle } from 'lucide-react';
import { useAccount, useWalletClient } from 'wagmi';
import { generateId } from 'dp1-js';
import { getAddress } from 'viem';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  channelFormCreateDescription,
  publishFormEditDescription,
} from '@/lib/publishFormDescriptions';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  editorModeListClass,
  editorModeTriggerClass,
} from '@/components/ui/tabs';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { generateChannelSlug } from '@/lib/utils';
import { ethereumAddressToDIDPKH } from '@/lib/signing';
import { signDocument, stripSignatureFields } from '@/lib/signing';
import { buildReplaceIntent } from '@/lib/replaceIntent';
import { useSignedImportGuard } from '@/hooks/useSignedImportGuard';
import { SignedImportNotice } from './PriorSignaturesNotice';
import { channelUnsignedPayloadForSigning } from '@/lib/channelSignPayload';
import { mergeChannelForPatch, overlayPublisherProfile } from '@/lib/dp1Merge';
import { flattenOwnedPages, useOwnedPlaylists } from '@/hooks/useOwnedDocuments';
import {
  FeedAPIError,
  feedChannelResourceUrl,
  feedPlaylistResourceUrl,
  friendlyPublishError,
  getChannel,
  replaceChannel,
  publishChannel,
  validatePlaylistURI,
  isDebugMode,
} from '@/lib/api';
import { FeedUrlToastDescription } from '@/components/FeedUrlToastDescription';
import {
  isWalletAuthorizedToOverwrite,
  wrongWalletForOverwriteMessage,
} from '@/lib/overwriteAuth';
import JsonFileDropZone from './JsonFileDropZone';
import {
  parseDocumentJson,
  pasteRefusal,
  typeRefusal,
} from '@/lib/documentJson';
import { prepareChannelForPublish } from '@/lib/preparePublish';
import { withoutEmptyCuratorRows } from '@/lib/dp1WalletSigner';
import PostPublishPanel from './PostPublishPanel';
import type { Channel, Entity } from '@/types/dp1';
import CuratorList from './CuratorList';

interface PlaylistURIStatus {
  uri: string;
  valid: boolean;
  reason?: string;
}

function parseChannelJson(
  text: string
): { channel: Channel } | { error: string } {
  const parsed = parseDocumentJson(text);
  if ('error' in parsed) return parsed;
  const data = parsed.value;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'Channel must be a JSON object.' };
  }
  const o = data as Record<string, unknown>;
  // Same order as `parseReviewDocument`, so one paste gets one reason on every surface.
  const wrongTypes = typeRefusal('channel', o);
  if (wrongTypes) return { error: wrongTypes };
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) {
    return { error: 'Title is required.' };
  }
  if (!Array.isArray(o.playlists)) {
    return { error: 'Property "playlists" must be an array.' };
  }
  if (o.playlists.length === 0) {
    return { error: 'At least one playlist URI is required.' };
  }
  // Validate playlist URIs
  for (let i = 0; i < o.playlists.length; i++) {
    const u = o.playlists[i];
    if (typeof u !== 'string' || !u.trim()) {
      return { error: `playlists[${i}] must be a non-empty URI string.` };
    }
    // Validate URI format and security
    const validation = validatePlaylistURI(u.trim());
    if (!validation.valid) {
      return {
        error: `playlists[${i}]: ${validation.reason || 'Invalid URI'}`,
      };
    }
  }
  return { channel: data as Channel };
}

/** Lenient parse for live JSON ↔ form sync (publish still uses strict `parseChannelJson`). */
function parseChannelJsonForFormSync(text: string): Channel | null {
  // A refused document never reaches form state; `pasteRefusal` tells the user why.
  if (pasteRefusal('channel', text)) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }
  const o = data as Record<string, unknown>;
  if (!('title' in o)) {
    return null;
  }
  if (!Array.isArray(o.playlists)) {
    return null;
  }
  return data as Channel;
}

/**
 * Unsigned channel ready to sign. Dropping the prior signatures here is only
 * safe because `useSignedImportGuard` saw them first and gates publishing.
 */
function channelFromJsonImport(raw: Channel, fallbackId: string): Channel {
  const rest = stripSignatureFields(raw);
  const created =
    typeof rest.created === 'string' && rest.created.trim() !== ''
      ? rest.created
      : new Date().toISOString();
  return {
    ...rest,
    id: rest.id || fallbackId,
    created,
    // parseChannelJson validates trimmed entries; sign the same trimmed values.
    playlists: rest.playlists.map((u) => (typeof u === 'string' ? u.trim() : u)),
  };
}

export default function ChannelForm({
  editId,
  onCancelEdit,
  onPublished,
  onViewPublished,
  initialPlaylistsText,
  appendPlaylistUrl,
}: {
  editId?: string;
  onCancelEdit?: () => void;
  onPublished?: () => void;
  /** Called when the user clicks "View all published" after a create publish. */
  onViewPublished?: () => void;
  /** Pre-fills the `playlists[]` field on initial mount. Used by the "Use in a channel" flow
   * after publishing a playlist. Ignored in edit mode. */
  initialPlaylistsText?: string;
  /** In edit mode, appends this URL to the loaded channel's `playlists[]` after
   * fetch completes. Used by the "Add to: <channel>" flow. */
  appendPlaylistUrl?: string;
} = {}) {
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { toast } = useToast();

  const loadedRef = useRef<Channel | null>(null);
  /**
   * Publisher of the last JSON-imported channel. The form has inputs for the
   * publisher's name/url only, so its Entity profile members (location, links,
   * avatar, …) are retained here and overlaid on form-built publishes.
   */
  const importedPublisherRef = useRef<Entity | null>(null);
  /** Stable `created` for new channels so JSON preview does not change every keystroke. */
  const newChannelCreatedRef = useRef<string>(new Date().toISOString());
  const [id, setId] = useState(() => generateId());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoadingDoc, setIsLoadingDoc] = useState(false);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [isAutoSlug, setIsAutoSlug] = useState(true);
  const [version, setVersion] = useState('1.0.0');
  const [summary, setSummary] = useState('');
  const [coverImage, setCoverImage] = useState('');

  // Publisher (always the connected wallet)
  const [publisherName, setPublisherName] = useState('');
  const [publisherUrl, setPublisherUrl] = useState('');

  // Curators (optional)
  const [curators, setCurators] = useState<Entity[]>([]);

  // Playlist URIs. Seeded by initialPlaylistsText on first mount so the "Use in a channel"
  // flow lands a freshly published playlist URL directly into the field.
  const [playlistsText, setPlaylistsText] = useState(() =>
    editId ? '' : (initialPlaylistsText?.trim() ?? '')
  );
  /** Sticky pre-fill from "Use in a channel". If set, dropping a channel JSON
   * whose `playlists[]` lacks this URL overrides it (with a toast), so the
   * user's explicit intent survives a JSON template drop. Cleared by remount
   * via the Dashboard's `key={pendingChannelPlaylistsText}`. */
  const useInChannelRef = useRef<string>(
    editId ? '' : (initialPlaylistsText?.trim() ?? '')
  );
  const [uriStatuses, setUriStatuses] = useState<PlaylistURIStatus[]>(() => {
    if (editId) return [];
    const seeded = (initialPlaylistsText ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    return seeded.map((uri) => {
      const validation = validatePlaylistURI(uri);
      return {
        uri,
        valid: validation.valid,
        reason: validation.reason,
      };
    });
  });

  // JSON editor
  const [jsonMode, setJsonMode] = useState<'form' | 'json'>('form');
  const [jsonText, setJsonText] = useState('');
  const jsonRefusal = useMemo(
    () => pasteRefusal('channel', jsonText),
    [jsonText]
  );

  const [isPublishing, setIsPublishing] = useState(false);
  const [publishedDoc, setPublishedDoc] = useState<{
    feedUrl: string;
    title: string;
    mode: 'create' | 'update';
    receipts: { title: string; description: string }[];
  } | null>(null);
  /** Set when an `appendPlaylistUrl` arrived via the "Add to: <channel>" flow.
   * Drives the sticky banner above the form. Cleared after a successful update
   * (or when the user cancels edit). */
  const [appendBanner, setAppendBanner] = useState<string | null>(null);

  const isEdit = Boolean(editId);

  // Issue #20: an imported document that someone else signed must not lose
  // that signature silently. See useSignedImportGuard.
  const walletDID = address
    ? ethereumAddressToDIDPKH(getAddress(address))
    : undefined;
  const signedImport = useSignedImportGuard(walletDID);
  const resetSignedImport = signedImport.reset;

  // The imported publisher profile belongs to the document being edited, not
  // to the connected wallet: switching accounts must not drop it (create
  // flow has no loaded document to recover it from). Reset only when the
  // edited document changes.
  useEffect(() => {
    importedPublisherRef.current = null;
    resetSignedImport();
  }, [editId, resetSignedImport]);

  useEffect(() => {
    if (!editId || !address) {
      loadedRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadError(null);
    setIsLoadingDoc(true);
    getChannel(editId)
      .then((ch) => {
        if (cancelled) return;
        loadedRef.current = ch;
        setId(ch.id || generateId());
        setTitle(ch.title);
        setIsAutoSlug(false);
        setSlug(ch.slug || '');
        setVersion(ch.version || '1.0.0');
        setSummary(ch.summary || '');
        setCoverImage(ch.coverImage || '');
        const pub = ch.publisher;
        setPublisherName(pub?.name || '');
        setPublisherUrl(pub?.url || '');
        setCurators(ch.curators?.length ? ch.curators : []);

        // "Add to: <channel>" flow: append the incoming playlist URL once,
        // dedupe-aware. Banner stays up until the user publishes or cancels.
        const incoming = (ch.playlists ?? [])
          .map((p) => (typeof p === 'string' ? p.trim() : ''))
          .filter((p) => p.length > 0);
        const toAppend = appendPlaylistUrl?.trim() ?? '';
        const merged =
          toAppend && !incoming.includes(toAppend)
            ? [...incoming, toAppend]
            : incoming;
        if (toAppend && !incoming.includes(toAppend)) {
          setAppendBanner(toAppend);
        }
        const lines = merged.join('\n');
        setPlaylistsText(lines);
        setUriStatuses(
          merged.map((uri) => {
            const validation = validatePlaylistURI(uri);
            return {
              uri,
              valid: validation.valid,
              reason: validation.reason,
            };
          })
        );
        const chForJson = { ...ch, playlists: merged };
        try {
          setJsonText(
            JSON.stringify(channelUnsignedPayloadForSigning(chForJson), null, 2)
          );
        } catch {
          setJsonText(
            JSON.stringify(stripSignatureFields(chForJson as object), null, 2)
          );
        }
        setJsonMode('form');
      })
      .catch((e) => {
        if (!cancelled) {
          setLoadError(
            e instanceof Error ? e.message : 'Failed to load channel'
          );
          loadedRef.current = null;
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingDoc(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editId, address, appendPlaylistUrl]);

  // Auto-generate slug
  const autoSlug = generateChannelSlug(title, id);
  const displaySlug = isAutoSlug ? autoSlug : slug;

  const handleValidateURIs = () => {
    const uris = playlistsText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (uris.length === 0) {
      toast({
        title: 'Error',
        description: 'Please enter at least one playlist URI',
        variant: 'destructive',
      });
      return;
    }

    const statuses: PlaylistURIStatus[] = uris.map((uri) => {
      const validation = validatePlaylistURI(uri);
      return {
        uri,
        valid: validation.valid,
        reason: validation.reason,
      };
    });

    setUriStatuses(statuses);
    toast({
      title: 'Validation Complete',
      description: `Checked ${uris.length} URIs`,
    });
  };

  const buildChannel = useCallback(
    (overridePlaylists?: string[]): Channel => {
      const created = newChannelCreatedRef.current;

      const playlists =
        overridePlaylists ??
        playlistsText
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0);

      const publisher: Entity = overlayPublisherProfile(
        importedPublisherRef.current ?? loadedRef.current?.publisher,
        {
          name: publisherName || '',
          key: ethereumAddressToDIDPKH(getAddress(address!)),
          url: publisherUrl || undefined,
        }
      );

      return {
        id,
        slug: displaySlug,
        title,
        version,
        created,
        playlists,
        publisher,
        curators:
          withoutEmptyCuratorRows(curators).length > 0
            ? withoutEmptyCuratorRows(curators)
            : undefined,
        summary: summary || undefined,
        coverImage: coverImage || undefined,
      };
    },
    [
      id,
      displaySlug,
      title,
      version,
      playlistsText,
      summary,
      coverImage,
      publisherName,
      publisherUrl,
      curators,
      address,
    ]
  );

  const serializeChannelJsonPreview = useCallback((): string => {
    if (!address) {
      return '';
    }
    if (isEdit && loadedRef.current) {
      const base = loadedRef.current;
      const playlists = playlistsText
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const publisher: Entity = overlayPublisherProfile(
        importedPublisherRef.current ?? base.publisher,
        {
          name: publisherName || '',
          key: ethereumAddressToDIDPKH(getAddress(address)),
          url: publisherUrl || undefined,
        }
      );
      const patchFields = {
        title: title.trim(),
        slug: displaySlug,
        version,
        playlists,
        publisher,
        curators: withoutEmptyCuratorRows(curators),
        summary: summary.trim() || undefined,
        coverImage: coverImage.trim() || undefined,
      };
      const merged = mergeChannelForPatch(base, patchFields);
      try {
        return JSON.stringify(
          channelUnsignedPayloadForSigning(merged),
          null,
          2
        );
      } catch {
        return JSON.stringify(stripSignatureFields(merged as object), null, 2);
      }
    }
    const channel = buildChannel();
    try {
      return JSON.stringify(channelUnsignedPayloadForSigning(channel), null, 2);
    } catch {
      return JSON.stringify(channel, null, 2);
    }
  }, [
    address,
    isEdit,
    title,
    displaySlug,
    version,
    summary,
    coverImage,
    publisherName,
    publisherUrl,
    curators,
    playlistsText,
    buildChannel,
  ]);

  const applyParsedChannelToForm = useCallback(
    (raw: Channel) => {
      const ch = channelFromJsonImport(raw, id);
      if (!isEdit && ch.created?.trim()) {
        newChannelCreatedRef.current = ch.created.trim();
      }
      const resolvedId = ch.id || id;
      setId(resolvedId);
      setTitle(ch.title);
      const auto = generateChannelSlug(ch.title, resolvedId);
      if (!ch.slug?.trim() || ch.slug.trim() === auto) {
        setIsAutoSlug(true);
        setSlug('');
      } else {
        setIsAutoSlug(false);
        setSlug(ch.slug.trim());
      }
      setVersion(
        ch.version?.trim()
          ? ch.version.trim()
          : isEdit
            ? (loadedRef.current?.version ?? version)
            : '1.0.0'
      );
      setSummary(ch.summary || '');
      setCoverImage(ch.coverImage || '');
      const pub = ch.publisher;
      importedPublisherRef.current = pub ?? null;
      setPublisherName(pub?.name || '');
      setPublisherUrl(pub?.url || '');
      setCurators(ch.curators?.length ? ch.curators : []);
      const lines = (ch.playlists ?? []).join('\n');
      setPlaylistsText(lines);
      const uris = lines
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      setUriStatuses(
        uris.map((uri) => {
          const validation = validatePlaylistURI(uri);
          return {
            uri,
            valid: validation.valid,
            reason: validation.reason,
          };
        })
      );
    },
    [id, isEdit, version]
  );

  const handleJsonTextChange = (value: string) => {
    setJsonText(value);
    signedImport.noteJsonText(value);
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }
    const channel = parseChannelJsonForFormSync(trimmed);
    if (!channel) {
      return;
    }

    // "Use in a channel" pre-fill is the user's explicit intent. The dropped
    // JSON is treated as a template, and the prefill resolves the template's
    // playlist slot:
    //   - Empty playlists[]               → set playlists[]=[prefill]
    //   - Single-entry playlists[]        → replace that entry with prefill
    //     (the typical "single-playlist template" the flow was designed for)
    //   - Multi-entry, prefill missing    → leave playlists[] alone; the user
    //     dropped a fuller template, so we ask them to edit it themselves
    //     rather than smuggle in an extra URL alongside the existing entries
    //   - Prefill already in playlists[]  → no-op
    // Consumed after the first swap so manual edits afterward stay manual.
    const preFill = useInChannelRef.current;
    let next = channel;
    if (!isEdit && preFill) {
      const existing = (channel.playlists ?? [])
        .map((p) => (typeof p === 'string' ? p.trim() : ''))
        .filter((p) => p.length > 0);
      if (existing.includes(preFill)) {
        // already references the prefill — nothing to do
      } else if (existing.length <= 1) {
        // empty or single-entry template: replace the slot with the prefill
        next = { ...channel, playlists: [preFill] };
        setJsonText(JSON.stringify(next, null, 2));
        toast({
          title: 'Playlist URL replaced',
          description:
            existing.length === 0
              ? `Set the channel's playlist to the one you just published (${preFill}).`
              : `Replaced the template playlist with the one you just published (${preFill}).`,
        });
      } else {
        // multi-entry template — don't auto-smuggle the prefill in alongside
        // unrelated playlists; the user has to add it explicitly.
        toast({
          title: 'Edit the JSON to use your playlist',
          description: `This channel references ${existing.length} playlists. Add ${preFill} to its playlists[] (or remove this template) before signing.`,
          variant: 'destructive',
        });
      }
      useInChannelRef.current = '';
    }

    applyParsedChannelToForm(next);
  };

  useEffect(() => {
    if (jsonMode !== 'form' || isLoadingDoc) {
      return;
    }
    if (!address) {
      return;
    }
    if (isEdit && !loadedRef.current) {
      return;
    }
    setJsonText(serializeChannelJsonPreview());
  }, [jsonMode, isLoadingDoc, address, isEdit, serializeChannelJsonPreview]);

  const handleGenerateJSON = () => {
    if (!address) {
      toast({
        title: 'Error',
        description: 'Connect a wallet to build channel JSON.',
        variant: 'destructive',
      });
      return;
    }
    setJsonText(serializeChannelJsonPreview());
    setJsonMode('json');
  };

  /**
   * Form-tab URI-validation gate: ensures every line in the playlists box was
   * checked and passed before we go anywhere near signing. JSON-tab mode
   * skips this — `parseChannelJson` enforces URI shape on its own.
   */
  const validateFormTabUris = (): string | null => {
    const playlists = playlistsText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (uriStatuses.length !== playlists.length) {
      return 'Please validate URIs before publishing';
    }
    if (uriStatuses.some((status) => !status.valid)) {
      return 'Please fix invalid URIs before publishing';
    }
    return null;
  };

  const handlePublish = async () => {
    if (!walletClient || !address) {
      toast({
        title: 'Error',
        description: 'Wallet not connected',
        variant: 'destructive',
      });
      return;
    }
    if (isEdit && (!editId || !loadedRef.current)) {
      toast({
        title: 'Error',
        description: loadError || 'Channel not loaded yet.',
        variant: 'destructive',
      });
      return;
    }
    // Fail closed on both tabs: the imported content is what gets published
    // from the Form tab too, after its signatures have left the editor.
    if (signedImport.blocked) {
      toast({
        title: 'This channel is already signed',
        description:
          'Confirm above that you want to discard its existing signatures, or publish it as signed from Review & sign.',
        variant: 'destructive',
      });
      return;
    }

    // Step 1: resolve raw document — from form state or imported JSON.
    let rawDocument: Channel;
    if (jsonMode === 'json') {
      const trimmed = jsonText.trim();
      if (!trimmed) {
        toast({
          title: 'Error',
          description: 'Paste channel JSON here, or use the Form tab.',
          variant: 'destructive',
        });
        return;
      }
      const parsed = parseChannelJson(trimmed);
      if ('error' in parsed) {
        toast({
          title: 'Invalid channel',
          description: parsed.error,
          variant: 'destructive',
        });
        return;
      }
      rawDocument = channelFromJsonImport(parsed.channel, id);
    } else {
      const uriError = validateFormTabUris();
      if (uriError) {
        toast({
          title: 'Invalid URIs',
          description: uriError,
          variant: 'destructive',
        });
        return;
      }
      rawDocument = buildChannel();
    }

    setIsPublishing(true);
    // See PlaylistForm: tracks whether we actually attempted a replace so the
    // catch can show the overwrite-specific message on wrong-wallet failures.
    let attemptedUpdate = isEdit;
    try {
      // Step 2: pre-flight overwrite detection. See PlaylistForm for the
      // rationale — same wallet re-publishing transparently replaces; different
      // wallet falls through to a friendly "wrong wallet" error from the replace.
      const targetId = rawDocument.id;
      let overwriteBase: Channel | undefined;
      if (!isEdit && targetId) {
        try {
          overwriteBase = await getChannel(targetId);
        } catch (e) {
          if (!(e instanceof FeedAPIError) || e.status !== 404) {
            // swallowed by design
          }
        }
      }
      // A form-built create that overwrites an existing channel: keep the
      // stored publisher's profile members the form has no input for.
      if (jsonMode !== 'json' && overwriteBase && rawDocument.publisher) {
        rawDocument = {
          ...rawDocument,
          publisher: overlayPublisherProfile(
            overwriteBase.publisher,
            rawDocument.publisher
          ),
        };
      }
      const walletDID = ethereumAddressToDIDPKH(getAddress(address));

      // Step 2b: pre-sign ownership gate. See PlaylistForm for rationale.
      if (overwriteBase && targetId) {
        if (
          !isWalletAuthorizedToOverwrite(overwriteBase, 'publisher', walletDID)
        ) {
          toast({
            title: 'Update failed',
            description: wrongWalletForOverwriteMessage('channel'),
            variant: 'destructive',
          });
          return;
        }
        attemptedUpdate = true;
      }

      // Step 3: route through the single publish pipeline. signedPayload and
      // wireBody come out together so they can't drift.
      const prepared = prepareChannelForPublish({
        rawDocument,
        walletDID,
        base: isEdit ? (loadedRef.current ?? undefined) : overwriteBase,
      });
      if ('validationErrors' in prepared) {
        toast({
          title: 'Validation Error',
          description: prepared.validationErrors[0],
          variant: 'destructive',
        });
        return;
      }
      prepared.toasts.forEach((t) => toast(t));

      // Step 4: sign and POST (create) or PUT (replace).
      const signature = await signDocument(
        prepared.signedBytes,
        walletClient,
        'publisher'
      );
      const body = { ...prepared.wireBody, signatures: [signature] };

      if (isEdit && editId) {
        const updated = await replaceChannel(
          editId,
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
        );
        onPublished?.();
        loadedRef.current = updated;
        setAppendBanner(null);
        toast({
          title: 'Updated',
          description: (
            <FeedUrlToastDescription
              url={feedChannelResourceUrl(
                updated.slug?.trim() || updated.id || ''
              )}
            />
          ),
        });
      } else if (overwriteBase && targetId) {
        const updated = await replaceChannel(
          targetId,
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
        );
        onPublished?.();
        const feedUrl = feedChannelResourceUrl(
          updated.slug?.trim() || updated.id || ''
        );
        setPublishedDoc({
          feedUrl,
          title: updated.title?.trim() || 'Untitled channel',
          mode: 'update',
          receipts: prepared.toasts.map((t) => ({
            title: t.title,
            description: t.description,
          })),
        });
        setTitle('');
        setSlug('');
        setIsAutoSlug(true);
        setSummary('');
        setCoverImage('');
        setPlaylistsText('');
        setUriStatuses([]);
        setPublisherName('');
        setPublisherUrl('');
        setCurators([]);
        setJsonText('');
        newChannelCreatedRef.current = new Date().toISOString();
        importedPublisherRef.current = null;
        resetSignedImport();
        setId(generateId());
      } else {
        const published = await publishChannel(body as Channel);
        onPublished?.();
        const feedUrl = feedChannelResourceUrl(
          published.slug?.trim() || published.id || ''
        );
        setPublishedDoc({
          feedUrl,
          title: published.title?.trim() || 'Untitled channel',
          mode: 'create',
          receipts: prepared.toasts.map((t) => ({
            title: t.title,
            description: t.description,
          })),
        });
        // Reset form (create only)
        setTitle('');
        setSlug('');
        setIsAutoSlug(true);
        setSummary('');
        setCoverImage('');
        setPlaylistsText('');
        setUriStatuses([]);
        setPublisherName('');
        setPublisherUrl('');
        setCurators([]);
        setJsonText('');
        newChannelCreatedRef.current = new Date().toISOString();
        importedPublisherRef.current = null;
        resetSignedImport();
        setId(generateId());
      }
    } catch (error) {
      console.error(
        attemptedUpdate ? 'Update failed:' : 'Publish failed:',
        error
      );
      toast({
        title: attemptedUpdate ? 'Update failed' : 'Publish failed',
        description: friendlyPublishError(
          error,
          'channel',
          attemptedUpdate ? 'update' : 'create'
        ),
        variant: 'destructive',
      });
    } finally {
      setIsPublishing(false);
    }
  };

  /** Playlists listing the wallet as curator (per the feed), surfaced as a
   * one-click picker so the user can compose this channel without
   * copy/pasting URLs. Loaded pages are offered newest first (cache shared
   * with the Published view), with a "More playlists" button while the feed
   * has further pages. */
  const ownedPlaylistsQuery = useOwnedPlaylists(address);
  const availablePlaylists = useMemo(
    () =>
      flattenOwnedPages(ownedPlaylistsQuery.data).map((p) => ({
        id: p.id,
        title: p.title || 'Untitled playlist',
        feedUrl: feedPlaylistResourceUrl(p.slug?.trim() || p.id),
      })),
    [ownedPlaylistsQuery.data]
  );

  const currentPlaylistUrls = useMemo(
    () =>
      new Set(
        playlistsText
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0)
      ),
    [playlistsText]
  );

  const handleAddPlaylistFromPicker = (url: string) => {
    if (currentPlaylistUrls.has(url)) {
      return;
    }
    const current = playlistsText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const next = [...current, url];
    setPlaylistsText(next.join('\n'));
    setUriStatuses(
      next.map((uri) => {
        const v = validatePlaylistURI(uri);
        return { uri, valid: v.valid, reason: v.reason };
      })
    );
    // Keep the JSON tab in sync even when not actively visible — otherwise a
    // user on the JSON tab clicking the picker would see no change in the
    // editor and assume nothing happened.
    if (address) {
      try {
        const channel = buildChannel(next);
        setJsonText(
          JSON.stringify(channelUnsignedPayloadForSigning(channel), null, 2)
        );
      } catch {
        // serialization failure surfaces on form-tab switch via the existing
        // serializeChannelJsonPreview effect; safe to no-op here.
      }
    }
    // The "Use in a channel" sticky ref is now redundant for this URL.
    if (useInChannelRef.current === url) {
      useInChannelRef.current = '';
    }
  };

  if (publishedDoc) {
    return (
      <PostPublishPanel
        kind="channel"
        mode={publishedDoc.mode}
        feedUrl={publishedDoc.feedUrl}
        title={publishedDoc.title}
        receipts={publishedDoc.receipts}
        onPublishAnother={() => setPublishedDoc(null)}
        onViewPublished={() => {
          if (onViewPublished) {
            onViewPublished();
          } else {
            setPublishedDoc(null);
          }
        }}
      />
    );
  }

  return (
    <>
      {appendBanner ? (
        <div className="mb-6 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
          <p className="text-[13px] font-medium text-foreground">
            Adding playlist to this channel
          </p>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
            {appendBanner}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            Review the playlists list below, then Sign &amp; update to apply.
          </p>
        </div>
      ) : null}
      <Card className="border-border/45 shadow-[0_2px_40px_-20px_rgba(15,23,42,0.15)]">
        <CardHeader className="space-y-2 pb-6">
          <p className="section-label">Channel</p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <CardTitle className="font-display text-2xl font-normal sm:text-[1.75rem]">
                {isEdit ? 'Edit channel' : 'New channel'}
              </CardTitle>
              <CardDescription className="text-[15px]">
                {isEdit
                  ? publishFormEditDescription
                  : channelFormCreateDescription}
              </CardDescription>
            </div>
            {isEdit && onCancelEdit ? (
              <Button
                type="button"
                variant="outline"
                className="shrink-0 gap-2 rounded-full"
                onClick={onCancelEdit}
              >
                <ArrowLeft className="size-4" aria-hidden />
                Back to list
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="pb-8">
          {isLoadingDoc ? (
            <div className="flex items-center gap-3 py-16 text-muted-foreground">
              <Loader2 className="size-5 animate-spin" aria-hidden />
              <span>Loading channel…</span>
            </div>
          ) : loadError ? (
            <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-[15px] text-destructive">
              {loadError}
            </p>
          ) : (
            <>
              {availablePlaylists.length > 0 ||
              ownedPlaylistsQuery.hasNextPage ||
              ownedPlaylistsQuery.isError ? (
                <div className="mb-6 rounded-xl border border-border/60 bg-muted/20 p-4">
                  <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Your published playlists
                  </p>
                  <p className="mb-3 text-xs text-muted-foreground">
                    Click to add to this channel's{' '}
                    <code className="font-mono">playlists</code> list. Works
                    whether you're on the Form or JSON tab.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {availablePlaylists.map((p) => {
                      const already = currentPlaylistUrls.has(p.feedUrl);
                      return (
                        <Button
                          key={p.id}
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={already}
                          onClick={() => handleAddPlaylistFromPicker(p.feedUrl)}
                          className="h-8 gap-2 rounded-full text-[12px]"
                        >
                          {already ? '✓' : '+'} {p.title}
                        </Button>
                      );
                    })}
                    {ownedPlaylistsQuery.hasNextPage ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={ownedPlaylistsQuery.isFetchingNextPage}
                        onClick={() => void ownedPlaylistsQuery.fetchNextPage()}
                        className="h-8 rounded-full text-[12px]"
                      >
                        {ownedPlaylistsQuery.isFetchingNextPage ? 'Loading…' : 'More playlists'}
                      </Button>
                    ) : null}
                  </div>
                  {ownedPlaylistsQuery.isError ? (
                    <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-destructive">
                      Couldn't load your playlists from the feed.
                      <Button
                        type="button"
                        variant="link"
                        disabled={ownedPlaylistsQuery.isFetching}
                        onClick={() => void ownedPlaylistsQuery.refetch()}
                        className="h-auto p-0 text-xs"
                      >
                        {ownedPlaylistsQuery.isFetching ? 'Retrying…' : 'Retry'}
                      </Button>
                    </p>
                  ) : null}
                </div>
              ) : null}
              <SignedImportNotice
                id="channel-discard-signatures"
                signatures={signedImport.foreign}
                walletDID={walletDID}
                kind="channel"
                checked={signedImport.confirmed}
                onCheckedChange={signedImport.setConfirmed}
              />
              <Tabs
                value={jsonMode}
                onValueChange={(v) => setJsonMode(v as 'form' | 'json')}
              >
                <TabsList className={editorModeListClass}>
                  <TabsTrigger value="form" className={editorModeTriggerClass}>
                    Form
                  </TabsTrigger>
                  <TabsTrigger value="json" className={editorModeTriggerClass}>
                    JSON
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="form" className="mt-8 space-y-10">
                  {/* Basic Info */}
                  <div className="space-y-5">
                    <h3 className="section-label">Details</h3>
                    <div className="grid gap-4">
                      <div>
                        <Label htmlFor="channel-title">Title *</Label>
                        <Input
                          id="channel-title"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          placeholder="My Channel"
                        />
                      </div>
                      <div>
                        <Label htmlFor="channel-slug">Slug</Label>
                        <div className="flex gap-2">
                          <Input
                            id="channel-slug"
                            value={displaySlug}
                            onChange={(e) => {
                              setSlug(e.target.value);
                              setIsAutoSlug(false);
                            }}
                            placeholder="Auto-generated from title"
                          />
                          {!isAutoSlug && (
                            <Button
                              variant="outline"
                              onClick={() => setIsAutoSlug(true)}
                            >
                              Reset
                            </Button>
                          )}
                        </div>
                        <p className="mt-1.5 text-xs text-muted-foreground/90">
                          Suggested: {autoSlug}
                        </p>
                      </div>
                      <div>
                        <Label htmlFor="channel-summary">Summary</Label>
                        <Textarea
                          id="channel-summary"
                          value={summary}
                          onChange={(e) => setSummary(e.target.value)}
                          placeholder="Description of your channel"
                          rows={3}
                        />
                      </div>
                      <div>
                        <Label htmlFor="channel-coverImage">
                          Cover Image URL
                        </Label>
                        <Input
                          id="channel-coverImage"
                          value={coverImage}
                          onChange={(e) => setCoverImage(e.target.value)}
                          placeholder="https://... or ipfs://..."
                        />
                      </div>
                    </div>
                  </div>

                  {/* Publisher */}
                  <Card className="border-border/40 bg-muted/15 shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="font-sans text-base font-medium tracking-normal">
                        Publisher
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div>
                        <Label>Key (from connected wallet)</Label>
                        <div className="mt-1.5 rounded-xl border border-border/50 bg-background/80 px-3 py-2 font-mono text-xs leading-relaxed text-muted-foreground">
                          {address
                            ? ethereumAddressToDIDPKH(getAddress(address))
                            : ''}
                        </div>
                      </div>
                      <div>
                        <Label htmlFor="publisher-name">Name *</Label>
                        <Input
                          id="publisher-name"
                          value={publisherName}
                          onChange={(e) => setPublisherName(e.target.value)}
                          placeholder="Publisher name"
                        />
                      </div>
                      <div>
                        <Label htmlFor="publisher-url">URL</Label>
                        <Input
                          id="publisher-url"
                          value={publisherUrl}
                          onChange={(e) => setPublisherUrl(e.target.value)}
                          placeholder="https://... (optional)"
                        />
                      </div>
                    </CardContent>
                  </Card>

                  {/* Curators (Optional) */}
                  {curators.length > 0 ? (
                    <CuratorList curators={curators} onChange={setCurators} />
                  ) : (
                    <Button
                      onClick={() =>
                        setCurators([{ name: '', key: '', url: '' }])
                      }
                      variant="outline"
                      className="w-full rounded-full border-dashed"
                    >
                      Add curators (optional)
                    </Button>
                  )}

                  {/* Playlist URIs */}
                  <div className="space-y-5">
                    <h3 className="section-label">Playlist URLs</h3>
                    {isDebugMode() && (
                      <p className="text-xs text-amber-800 dark:text-amber-200/90">
                        Debug mode: http and local playlist URLs are allowed.
                      </p>
                    )}
                    <div>
                      <Label htmlFor="playlists">
                        Playlist URIs (one per line) *
                      </Label>
                      <Textarea
                        id="playlists"
                        value={playlistsText}
                        onChange={(e) => setPlaylistsText(e.target.value)}
                        placeholder="https://feed.feralfile.com/api/v1/playlists/..."
                        rows={6}
                        className="font-mono text-[13px] leading-relaxed"
                      />
                    </div>

                    <Button
                      onClick={handleValidateURIs}
                      variant="outline"
                      className="rounded-full"
                    >
                      Check URLs
                    </Button>

                    {/* URI Status Display */}
                    {uriStatuses.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-[13px] font-medium text-muted-foreground">
                          Results
                        </h4>
                        {uriStatuses.map((status, index) => (
                          <div
                            key={index}
                            className="flex items-start gap-3 rounded-xl border border-border/50 bg-background/50 px-3 py-2.5"
                          >
                            <span className="mt-0.5 shrink-0 text-muted-foreground">
                              {!status.valid ? (
                                <MinusCircle
                                  className="size-4 text-destructive"
                                  aria-hidden
                                />
                              ) : (
                                <Check
                                  className="size-4 text-foreground/70"
                                  aria-hidden
                                />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-mono text-[13px] text-foreground">
                                {status.uri}
                              </p>
                              {!status.valid && status.reason && (
                                <p className="mt-1 text-xs text-destructive">
                                  {status.reason}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex flex-col-reverse gap-3 border-t border-border/50 pt-8 sm:flex-row sm:justify-end">
                    <Button
                      variant="outline"
                      className="rounded-full"
                      onClick={handleGenerateJSON}
                    >
                      Preview JSON
                    </Button>
                    <Button
                      className="rounded-full px-8"
                      onClick={handlePublish}
                      disabled={isPublishing}
                    >
                      {isPublishing
                        ? isEdit
                          ? 'Saving…'
                          : 'Publishing…'
                        : isEdit
                          ? 'Sign & update'
                          : 'Sign & publish'}
                    </Button>
                  </div>
                </TabsContent>

                <TabsContent value="json" className="mt-8">
                  <div className="space-y-6">
                    <JsonFileDropZone
                      value={jsonText}
                      onChange={handleJsonTextChange}
                      rows={20}
                    />
                    {jsonRefusal ? (
                      <p role="alert" className="text-sm text-destructive">
                        {jsonRefusal}
                      </p>
                    ) : null}
                    <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                      <Button
                        variant="outline"
                        className="rounded-full"
                        onClick={() => setJsonMode('form')}
                      >
                        Back to form
                      </Button>
                      <Button
                        className="rounded-full px-8"
                        onClick={handlePublish}
                        disabled={isPublishing}
                      >
                        {isPublishing
                          ? isEdit
                            ? 'Saving…'
                            : 'Publishing…'
                          : isEdit
                            ? 'Sign & update'
                            : 'Sign & publish'}
                      </Button>
                    </div>
                  </div>
                </TabsContent>
              </Tabs>
            </>
          )}
        </CardContent>
      </Card>
    </>
  );
}
