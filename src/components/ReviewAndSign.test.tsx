import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ReviewAndSign from './ReviewAndSign'
import * as apiModule from '@/lib/api'
import { EXTENSIONS_UNKNOWN_MESSAGE } from '@/lib/dp1ExtensionPolicy'
import * as signingModule from '@/lib/signing'
import { ethereumAddressToDIDPKH } from '@/lib/signing'

const TEST_WALLET = '0x000000000000000000000000000000000000aBcD'
const TEST_WALLET_DID = ethereumAddressToDIDPKH(TEST_WALLET)
const OTHER_WALLET_DID = ethereumAddressToDIDPKH(
  '0x1111111111111111111111111111111111111111'
)

const wallet = vi.hoisted(() => ({ connected: true }))
vi.mock('wagmi', () => {
  const address = '0x000000000000000000000000000000000000aBcD'
  return {
    useAccount: () =>
      wallet.connected ? { isConnected: true, address } : { isConnected: false, address: undefined },
    useWalletClient: () => ({ data: wallet.connected ? { account: { address } } : undefined }),
  }
})

const extensions = vi.hoisted(() => ({ state: 'on' as 'on' | 'off' | 'unknown' }))
vi.mock('@/context/Dp1ExtensionsContext', () => ({
  useDp1Extensions: () => ({
    extensionsEnabled: extensions.state === 'on',
    extensionsState: extensions.state,
    extensionsLoading: false,
  }),
}))

const toastMock = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
  // Toaster reads the hook module too; give it an inert list.
  toast: vi.fn(),
}))
vi.mock('@/components/ui/toaster', () => ({
  Toaster: () => null,
}))

// The wallet widget pulls in useDisconnect/useConnect — irrelevant here; a
// marker is enough to assert where a way to connect is offered.
vi.mock('./WalletConnect', () => ({
  default: () => <div data-testid="wallet-connect" />,
}))

vi.mock('@/lib/signing', async () => {
  const actual = await vi.importActual<typeof import('@/lib/signing')>(
    '@/lib/signing'
  )
  return {
    ...actual,
    signDocument: vi.fn(async (_raw, _wc, role: 'curator' | 'publisher') => ({
      alg: 'eip191',
      kid: actual.ethereumAddressToDIDPKH(
        '0x000000000000000000000000000000000000aBcD'
      ),
      ts: new Date().toISOString(),
      payload_hash: 'sha256:test',
      role,
      sig: 'test-signature',
    })),
  }
})

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof apiModule>('@/lib/api')
  return {
    ...actual,
    getPlaylist: vi.fn(),
    getChannel: vi.fn(),
    publishPlaylist: vi.fn(),
    publishChannel: vi.fn(),
    publishSignedDocument: vi.fn(),
    replacePlaylist: vi.fn(),
    replaceChannel: vi.fn(),
  }
})

const mockedApi = apiModule as typeof apiModule & {
  getPlaylist: ReturnType<typeof vi.fn>
  getChannel: ReturnType<typeof vi.fn>
  publishPlaylist: ReturnType<typeof vi.fn>
  publishChannel: ReturnType<typeof vi.fn>
  publishSignedDocument: ReturnType<typeof vi.fn>
  replacePlaylist: ReturnType<typeof vi.fn>
}
const mockedSigning = signingModule as typeof signingModule & {
  signDocument: ReturnType<typeof vi.fn>
}

const PLAYLIST_ID = '385f79b6-a45f-4c1c-8080-e93a192adccc'

const pastedPlaylist = {
  dpVersion: '1.1.0',
  id: PLAYLIST_ID,
  title: 'Pasted Playlist',
  items: [{ source: 'https://example.com/art1.png' }],
}

function pasteJson(doc: unknown) {
  fireEvent.change(screen.getByPlaceholderText(/paste DP-1 JSON/i), {
    target: { value: JSON.stringify(doc) },
  })
}

// The editor is debounced (400ms) before parse/preflight run, so every
// assertion below goes through waitFor.
describe('ReviewAndSign', () => {
  beforeEach(() => {
    localStorage.clear()
    toastMock.mockClear()
    mockedSigning.signDocument.mockClear()
    for (const fn of [
      mockedApi.getPlaylist,
      mockedApi.getChannel,
      mockedApi.publishPlaylist,
      mockedApi.publishChannel,
      mockedApi.publishSignedDocument,
      mockedApi.replacePlaylist,
    ]) {
      fn.mockReset()
    }
  })

  it('shows a parse error for invalid JSON and never hits the feed', async () => {
    render(<ReviewAndSign />)
    fireEvent.change(screen.getByPlaceholderText(/paste DP-1 JSON/i), {
      target: { value: 'not json' },
    })
    await waitFor(() => {
      expect(screen.getByText(/Not valid JSON/i)).toBeInTheDocument()
    })
    expect(mockedApi.getPlaylist).not.toHaveBeenCalled()
  })

  it('creates: summary + attestation render, sign POSTs with a curator signature', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))
    mockedApi.publishPlaylist.mockImplementation(async (p) => ({
      ...(p as Record<string, unknown>),
      slug: 'pasted-playlist',
    }))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)

    // Plain-language attestation from the prepared (post-pipeline) document.
    await waitFor(() => {
      expect(screen.getByText(/What you are signing/i)).toBeInTheDocument()
      expect(screen.getByText(/1 artwork \/ item/i)).toBeInTheDocument()
      expect(screen.getByText(/role: curator/i)).toBeInTheDocument()
    })

    const signButton = await screen.findByRole('button', { name: /Sign & publish/i })
    fireEvent.click(signButton)

    await waitFor(() => {
      expect(mockedApi.publishPlaylist).toHaveBeenCalledTimes(1)
    })
    expect(mockedSigning.signDocument).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'curator'
    )
    const body = mockedApi.publishPlaylist.mock.calls[0][0] as {
      signatures: Array<{ role: string; kid: string }>
    }
    expect(body.signatures).toHaveLength(1)
    expect(body.signatures[0].role).toBe('curator')
    expect(mockedApi.replacePlaylist).not.toHaveBeenCalled()
    // Post-publish panel with the feed URL.
    expect(await screen.findByText(/Playlist published/i)).toBeInTheDocument()
  })

  it('blocks signing when the feed copy was signed by a different wallet', async () => {
    mockedApi.getPlaylist.mockResolvedValue({
      ...pastedPlaylist,
      signatures: [
        {
          alg: 'eip191',
          kid: OTHER_WALLET_DID,
          ts: '2026-01-01T00:00:00Z',
          payload_hash: 'sha256:x',
          role: 'curator',
          sig: 's',
        },
      ],
    })

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)

    await waitFor(() => {
      expect(screen.getByText(/published by a different wallet/i)).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
    expect(mockedApi.publishPlaylist).not.toHaveBeenCalled()
    expect(mockedApi.replacePlaylist).not.toHaveBeenCalled()
  })

  it('updates: summary reflects the MERGED document, and sign PATCHes', async () => {
    // Feed copy owned by this wallet, carrying a dynamicQuery the paste omits.
    // The merge resurrects it — the review pane must disclose it (issue #10:
    // the summary describes what is signed, not what was pasted).
    mockedApi.getPlaylist.mockResolvedValue({
      ...pastedPlaylist,
      title: 'Old title',
      dynamicQuery: {
        profile: 'https-json-v1',
        endpoint: 'https://api.example/items',
        responseMapping: { itemsPath: 'data', itemSchema: 'dp1/1.1' },
      },
      signatures: [
        {
          alg: 'eip191',
          kid: TEST_WALLET_DID,
          ts: '2026-01-01T00:00:00Z',
          payload_hash: 'sha256:x',
          role: 'curator',
          sig: 's',
        },
      ],
    })
    mockedApi.replacePlaylist.mockImplementation(async (_id, body, _authorization) => ({
      ...(body as Record<string, unknown>),
      id: PLAYLIST_ID,
      slug: 'pasted-playlist',
    }))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)

    await waitFor(() => {
      // Resurrected dynamicQuery is disclosed in the facts…
      expect(screen.getByText(/loaded live/i)).toBeInTheDocument()
      // …and the pane says this is a merged update, not a fresh publish.
      expect(screen.getByText(/merged result/i)).toBeInTheDocument()
      expect(screen.getByText(/replace/i, { selector: 'strong' })).toBeInTheDocument()
    })

    fireEvent.click(
      await screen.findByRole('button', { name: /Sign & replace on feed/i })
    )
    await waitFor(() => {
      expect(mockedApi.replacePlaylist).toHaveBeenCalledTimes(1)
    })
    expect(mockedApi.replacePlaylist.mock.calls[0][0]).toBe(PLAYLIST_ID)
    expect(mockedApi.publishPlaylist).not.toHaveBeenCalled()
  })

  it('signs channels with the publisher role and publishes via the channel endpoint', async () => {
    mockedApi.getChannel.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))
    mockedApi.publishChannel.mockImplementation(async (c) => ({
      ...(c as Record<string, unknown>),
      slug: 'test-channel',
    }))

    render(<ReviewAndSign />)
    // Publisher carries a name: the pipeline's validateChannelFields requires
    // one (the wallet injection only supplies the key), and real ff-cli
    // output declares the publishing entity.
    pasteJson({
      version: '1.1.0',
      title: 'Test Channel',
      publisher: { name: 'Test Gallery', key: OTHER_WALLET_DID },
      playlists: ['https://feed.example/api/v1/playlists/p1'],
    })

    await waitFor(() => {
      expect(screen.getByText(/role: publisher/i)).toBeInTheDocument()
      // Non-transitive coverage is the load-bearing disclosure for channels.
      expect(screen.getByText(/without your re-approval/i)).toBeInTheDocument()
    })

    fireEvent.click(await screen.findByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    expect(mockedSigning.signDocument).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'publisher'
    )
  })

  // The page's whole promise is that the signature covers what was read. Both
  // stages upstream of `prepared` are asynchronous (400ms debounce, then a feed
  // GET), so an edit landing inside either window used to leave a live Sign
  // button wired to the previous document's bytes.
  it('withdraws the sign button while the editor is ahead of the prepared bytes', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)
    await screen.findByRole('button', { name: /Sign & publish/i })

    pasteJson({ ...pastedPlaylist, title: 'Edited Playlist' })

    // Asserted synchronously and without waitFor on purpose: the unsafe window
    // is the 400ms before the debounce fires, and any wait would let the page
    // settle into a legitimately signable state and hide the regression.
    expect(screen.getByText(/Reading your edits/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
    expect(mockedApi.publishPlaylist).not.toHaveBeenCalled()
  })

  it('carries the typed attribution name into the injected curator', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))
    mockedApi.publishPlaylist.mockImplementation(async (p) => ({
      ...(p as Record<string, unknown>),
      slug: 'pasted-playlist',
    }))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)
    fireEvent.change(screen.getByLabelText(/Attribution name/i), {
      target: { value: 'Test Curator' },
    })

    fireEvent.click(await screen.findByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishPlaylist).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishPlaylist.mock.calls[0][0] as {
      curators: Array<{ name: string; key: string }>
    }
    expect(body.curators).toHaveLength(1)
    expect(body.curators[0].name).toBe('Test Curator')
    expect(body.curators[0].key).toBe(TEST_WALLET_DID)
  })

  it('never overwrites a curator name the document already declares', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))
    mockedApi.publishPlaylist.mockImplementation(async (p) => p as Record<string, unknown>)

    render(<ReviewAndSign />)
    pasteJson({
      ...pastedPlaylist,
      curators: [{ name: 'Declared Name', key: TEST_WALLET_DID }],
    })
    fireEvent.change(screen.getByLabelText(/Attribution name/i), {
      target: { value: 'Typed Name' },
    })

    fireEvent.click(await screen.findByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishPlaylist).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishPlaylist.mock.calls[0][0] as {
      curators: Array<{ name: string }>
    }
    expect(body.curators[0].name).toBe('Declared Name')
  })

  it('withdraws the sign button while the attribution name is ahead of the prepared bytes', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)
    await screen.findByRole('button', { name: /Sign & publish/i })

    fireEvent.change(screen.getByLabelText(/Attribution name/i), {
      target: { value: 'Late Edit' },
    })

    // Same synchronous assertion rationale as the editor-text variant: the
    // unsafe window is the 400ms before the debounce fires.
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
  })

  it('signs the document in the editor, not the one it replaced', async () => {
    mockedApi.getPlaylist.mockRejectedValue(new apiModule.FeedAPIError('nf', 404))
    mockedApi.publishPlaylist.mockImplementation(async (p) => ({
      ...(p as Record<string, unknown>),
      slug: 'edited-playlist',
    }))

    render(<ReviewAndSign />)
    pasteJson(pastedPlaylist)
    await screen.findByRole('button', { name: /Sign & publish/i })

    pasteJson({ ...pastedPlaylist, title: 'Edited Playlist' })

    fireEvent.click(await screen.findByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishPlaylist).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishPlaylist.mock.calls[0][0] as { title: string }
    expect(body.title).toBe('Edited Playlist')
  })
})

describe('ReviewAndSign — attribution recall', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('prefills the attribution name from the last published value', () => {
    localStorage.setItem('dp1-publisher.attribution-name', 'Sean Moss-Pultz')
    render(<ReviewAndSign />)
    expect(screen.getByLabelText(/attribution name/i)).toHaveValue('Sean Moss-Pultz')
  })

  it('starts empty when nothing was remembered', () => {
    render(<ReviewAndSign />)
    expect(screen.getByLabelText(/attribution name/i)).toHaveValue('')
  })
})

describe('ReviewAndSign — feed extension state unknown', () => {
  beforeEach(() => {
    extensions.state = 'unknown'
    mockedSigning.signDocument.mockClear()
    for (const fn of [
      mockedApi.getPlaylist,
      mockedApi.getChannel,
      mockedApi.publishPlaylist,
      mockedApi.publishChannel,
      mockedApi.publishSignedDocument,
      mockedApi.replacePlaylist,
    ]) {
      fn.mockReset()
    }
  })
  afterEach(() => {
    extensions.state = 'on'
  })

  it.each([
    ['playlist', pastedPlaylist],
    ['channel', { version: '1.0.0', title: 'C', playlists: ['https://feed.example/p/1'] }],
  ])('prepares and signs nothing for a pasted %s', async (_kind, doc) => {
    render(<ReviewAndSign />)
    pasteJson(doc)

    await waitFor(() =>
      expect(screen.getByText(EXTENSIONS_UNKNOWN_MESSAGE)).toBeInTheDocument()
    )
    expect(screen.queryByRole('button', { name: /Sign & (publish|update)/i })).toBeNull()
    expect(mockedApi.getPlaylist).not.toHaveBeenCalled()
    expect(mockedApi.getChannel).not.toHaveBeenCalled()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
    expect(mockedApi.publishPlaylist).not.toHaveBeenCalled()
    expect(mockedApi.publishChannel).not.toHaveBeenCalled()
  })
})

// Issue #20: a document that already carries someone else's signature must
// never lose it silently. The connected wallet (TEST_WALLET) is a bystander to
// these documents; NODE's domain key signed them.
describe('ReviewAndSign — documents that are already signed', () => {
  const DOMAIN_DID = 'did:key:z6MkExampleNodeDomainKey'
  const CHANNEL_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479'
  const domainSignature = {
    alg: 'ed25519',
    kid: DOMAIN_DID,
    ts: '2026-08-20T00:00:00Z',
    payload_hash: 'sha256:abc',
    role: 'publisher',
    sig: 'c2ln',
  }
  const signedChannel = {
    id: CHANNEL_ID,
    slug: 'node-occupy',
    created: '2026-08-20T00:00:00Z',
    version: '1.1.0',
    title: 'NODE / OCCUPY',
    publisher: { name: 'NODE', key: DOMAIN_DID },
    playlists: ['https://feed.example/api/v1/playlists/p1'],
    signatures: [domainSignature],
  }
  const notFound = () => new apiModule.FeedAPIError('nf', 404)

  beforeEach(() => {
    wallet.connected = true
    localStorage.clear()
    toastMock.mockClear()
    mockedSigning.signDocument.mockClear()
    for (const fn of [
      mockedApi.getPlaylist,
      mockedApi.getChannel,
      mockedApi.publishPlaylist,
      mockedApi.publishChannel,
      mockedApi.publishSignedDocument,
      mockedApi.replacePlaylist,
    ]) {
      fn.mockReset()
    }
  })
  afterEach(() => {
    wallet.connected = true
  })

  it('needs no wallet at all to publish as signed', async () => {
    wallet.connected = false
    mockedApi.getChannel.mockRejectedValue(notFound())
    mockedApi.publishSignedDocument.mockResolvedValue(signedChannel)

    render(<ReviewAndSign />)
    pasteJson(signedChannel)

    fireEvent.click(await screen.findByRole('button', { name: /Publish as signed/i }))
    await waitFor(() => {
      expect(mockedApi.publishSignedDocument).toHaveBeenCalledWith(
        'channel',
        JSON.stringify(signedChannel)
      )
    })
    // A did:key signer cannot be the user's wallet; no reason to suggest connecting.
    expect(screen.queryByTestId('own-wallet-hint')).toBeNull()
  })

  // Review finding: with no wallet connected the user's own signature reads as
  // foreign, and an own document fetched from the feed already exists there.
  // That state must offer the connection, not leave "discard" as the only exit.
  it('offers to connect when a disconnected user pastes a wallet-signed document that is already on the feed', async () => {
    wallet.connected = false
    const own = {
      ...pastedPlaylist,
      slug: 'pasted-playlist',
      created: '2026-01-01T00:00:00Z',
      items: [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', source: 'https://example.com/art1.png' }],
      signatures: [{ ...domainSignature, alg: 'eip191', kid: TEST_WALLET_DID, role: 'curator' }],
    }
    mockedApi.getPlaylist.mockResolvedValue(own)

    render(<ReviewAndSign />)
    pasteJson(own)

    expect(await screen.findByText(/already on the feed/i)).toBeInTheDocument()
    expect(screen.getByText(/If the owner is your wallet, connect it/i)).toBeInTheDocument()
    const hint = screen.getByTestId('own-wallet-hint')
    expect(hint).toContainElement(screen.getByTestId('wallet-connect'))
    expect(mockedApi.publishSignedDocument).not.toHaveBeenCalled()
  })

  // Review nit: "re-sign" was chosen for one signer's document. A document
  // from someone else must open on the safe default again.
  it('returns to the as-signed default when a document from a different signer is pasted', async () => {
    mockedApi.getChannel.mockRejectedValue(notFound())

    render(<ReviewAndSign />)
    pasteJson(signedChannel)
    fireEvent.click(
      await screen.findByRole('radio', { name: /Discard these signatures and sign with my wallet/i })
    )
    await screen.findByRole('button', { name: /Sign & publish/i })

    const otherKey = 'did:key:z6MkOtherSignerOtherSignerOtherSignerOtherSigner'
    pasteJson({
      ...signedChannel,
      publisher: { name: 'Other', key: otherKey },
      signatures: [{ ...domainSignature, kid: otherKey }],
    })

    expect(await screen.findByRole('button', { name: /Publish as signed/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /^Publish as signed/i })).toBeChecked()
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()
  })

  it('choosing as-signed again after confirming a discard withdraws the wallet path', async () => {
    mockedApi.getChannel.mockRejectedValue(notFound())

    render(<ReviewAndSign />)
    pasteJson(signedChannel)
    fireEvent.click(
      await screen.findByRole('radio', { name: /Discard these signatures and sign with my wallet/i })
    )
    fireEvent.click(await screen.findByRole('checkbox', { name: /sign with my wallet/i }))
    expect(screen.getByRole('button', { name: /Sign & publish/i })).toBeEnabled()

    fireEvent.click(screen.getByRole('radio', { name: /^Publish as signed/i }))
    expect(await screen.findByRole('button', { name: /Publish as signed/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
  })

  it('defaults to publishing as signed: the pasted text is POSTed verbatim and the wallet never signs', async () => {
    mockedApi.getChannel.mockRejectedValue(notFound())
    mockedApi.publishSignedDocument.mockResolvedValue(signedChannel)

    render(<ReviewAndSign />)
    pasteJson(signedChannel)

    // The signer is named, and the summary stops talking about "your signature".
    const choice = await screen.findByTestId('signed-document-choice')
    expect(choice).toHaveTextContent(DOMAIN_DID)
    expect(screen.getByText(/You are not signing anything/i)).toBeInTheDocument()
    expect(screen.queryByText(/role: publisher\) attests/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Sign & publish/i })).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: /Publish as signed/i }))
    await waitFor(() => {
      expect(mockedApi.publishSignedDocument).toHaveBeenCalledTimes(1)
    })
    expect(mockedApi.publishSignedDocument).toHaveBeenCalledWith(
      'channel',
      JSON.stringify(signedChannel)
    )
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()
    expect(mockedApi.publishChannel).not.toHaveBeenCalled()
    expect(await screen.findByText(/Published as signed/i)).toBeInTheDocument()
  })

  it('refuses to publish as signed when the id is already on the feed', async () => {
    mockedApi.getChannel.mockResolvedValue(signedChannel)

    render(<ReviewAndSign />)
    pasteJson(signedChannel)

    expect(await screen.findByText(/already on the feed/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Publish as signed/i })).toBeNull()
    expect(mockedApi.publishSignedDocument).not.toHaveBeenCalled()
  })

  it('refuses to publish as signed when the document lacks what the page would normally fill in', async () => {
    const { slug: _slug, ...withoutSlug } = signedChannel

    render(<ReviewAndSign />)
    pasteJson(withoutSlug)

    expect(await screen.findByText(/cannot be published as signed/i)).toBeInTheDocument()
    expect(screen.getByText(/missing "slug"/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Publish as signed/i })).toBeNull()
    // Decided locally; no reason to ask the feed.
    expect(mockedApi.getChannel).not.toHaveBeenCalled()
  })

  it('re-signing needs an explicit confirmation that names the key, and editing the text voids it', async () => {
    mockedApi.getChannel.mockRejectedValue(notFound())
    mockedApi.publishChannel.mockImplementation(async (c) => c as Record<string, unknown>)

    render(<ReviewAndSign />)
    pasteJson(signedChannel)

    fireEvent.click(
      await screen.findByRole('radio', { name: /Discard these signatures and sign with my wallet/i })
    )

    const signButton = await screen.findByRole('button', { name: /Sign & publish/i })
    expect(signButton).toBeDisabled()
    const confirm = screen.getByRole('checkbox', { name: /sign with my wallet/i })
    expect(confirm).not.toBeChecked()
    // The confirmation names both sides of the swap.
    expect(confirm.closest('div')).toHaveTextContent(DOMAIN_DID)
    expect(confirm.closest('label')).toHaveTextContent(TEST_WALLET_DID)

    fireEvent.click(confirm)
    expect(screen.getByRole('button', { name: /Sign & publish/i })).toBeEnabled()

    // A different document is a different decision.
    pasteJson({ ...signedChannel, title: 'NODE / OCCUPY (edited)' })
    await waitFor(() => {
      expect(screen.getByText(/NODE \/ OCCUPY \(edited\)/)).toBeInTheDocument()
    })
    const confirmAgain = await screen.findByRole('checkbox', { name: /sign with my wallet/i })
    expect(confirmAgain).not.toBeChecked()
    expect(screen.getByRole('button', { name: /Sign & publish/i })).toBeDisabled()
    expect(mockedSigning.signDocument).not.toHaveBeenCalled()

    fireEvent.click(confirmAgain)
    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishChannel.mock.calls[0][0] as {
      publisher: { key: string }
      signatures: Array<{ kid: string }>
    }
    expect(body.signatures.map((s) => s.kid)).toEqual([TEST_WALLET_DID])
    expect(body.publisher.key).toBe(TEST_WALLET_DID)
    expect(mockedApi.publishSignedDocument).not.toHaveBeenCalled()
  })

  // Pasting back a document fetched from the feed is the everyday round trip:
  // the only signatures on it are this wallet's and the feed's receipt.
  it("asks nothing when the only signatures are the wallet's own and the feed's", async () => {
    mockedApi.getPlaylist.mockRejectedValue(notFound())
    mockedApi.publishPlaylist.mockImplementation(async (p) => p as Record<string, unknown>)

    render(<ReviewAndSign />)
    pasteJson({
      ...pastedPlaylist,
      signatures: [
        { ...domainSignature, alg: 'eip191', kid: TEST_WALLET_DID, role: 'curator' },
        { ...domainSignature, kid: 'did:key:z6MkFeed', role: 'feed' },
      ],
    })

    const signButton = await screen.findByRole('button', { name: /Sign & publish/i })
    expect(signButton).toBeEnabled()
    expect(screen.queryByTestId('signed-document-choice')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})

