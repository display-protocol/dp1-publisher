import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithQueryClient as render } from '@/test/renderWithQueryClient'
import ChannelForm from './ChannelForm'
import * as apiModule from '@/lib/api'
import { ethereumAddressToDIDPKH } from '@/lib/signing'

const TEST_WALLET = '0x000000000000000000000000000000000000aBcD'
const TEST_WALLET_DID = ethereumAddressToDIDPKH(TEST_WALLET)

const wallet = vi.hoisted(() => ({
  address: '0x000000000000000000000000000000000000aBcD',
}))

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: wallet.address }),
  useWalletClient: () => ({ data: { account: { address: wallet.address } } }),
}))

const signKid = ethereumAddressToDIDPKH('0x000000000000000000000000000000000000aBcD')

const toastMock = vi.fn()
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: toastMock }),
}))

vi.mock('@/lib/signing', async () => {
  const actual = await vi.importActual<typeof import('@/lib/signing')>(
    '@/lib/signing',
  )
  return {
    ...actual,
    signDocument: vi.fn(async (_raw, _wc, role: 'curator' | 'publisher') => ({
      alg: 'eip191',
      kid: signKid,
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
    publishChannel: vi.fn(),
    getChannel: vi.fn(),
    replaceChannel: vi.fn(),
    listPlaylists: vi.fn(),
  }
})

const mockedApi = apiModule as typeof apiModule & {
  publishChannel: ReturnType<typeof vi.fn>
  getChannel: ReturnType<typeof vi.fn>
  replaceChannel: ReturnType<typeof vi.fn>
  listPlaylists: ReturnType<typeof vi.fn>
}

function fillFormAndPublish(title: string, playlistUrl: string) {
  fireEvent.change(screen.getByLabelText(/Title \*/i), {
    target: { value: title },
  })
  // Channel form requires a publisher name; pick the input by its id directly
  // since /Name \*/ would otherwise collide with curator name fields.
  const publisherNameInput = document.querySelector(
    '#publisher-name',
  ) as HTMLInputElement
  fireEvent.change(publisherNameInput, {
    target: { value: 'Test Publisher' },
  })
  fireEvent.change(screen.getByLabelText(/Playlist URIs/i), {
    target: { value: playlistUrl },
  })
  fireEvent.click(screen.getByRole('button', { name: /Check URLs/i }))
  fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
}

describe('ChannelForm — publish flow', () => {
  beforeEach(() => {
    toastMock.mockClear()
    mockedApi.publishChannel.mockReset()
    mockedApi.getChannel.mockReset()
    mockedApi.replaceChannel.mockReset()
    mockedApi.listPlaylists.mockReset()
    mockedApi.listPlaylists.mockResolvedValue({ items: [], hasMore: false })
  })

  it('regenerates id after a successful create, so "Publish another" POSTs a fresh channel', async () => {
    mockedApi.getChannel.mockRejectedValue(new apiModule.FeedAPIError('not found', 404))
    mockedApi.publishChannel.mockImplementation(async (c) => ({
      ...(c as Record<string, unknown>),
      slug: 'first-slug',
    }))

    render(<ChannelForm />)
    fillFormAndPublish('First channel', 'https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a')

    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const firstId = (mockedApi.publishChannel.mock.calls[0][0] as { id: string }).id

    const publishAnother = await screen.findByRole('button', {
      name: /Publish another/i,
    })
    fireEvent.click(publishAnother)

    fillFormAndPublish('Second channel', 'https://feed.example/api/v1/playlists/p2')

    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(2)
    })
    const secondId = (mockedApi.publishChannel.mock.calls[1][0] as { id: string }).id
    expect(secondId).not.toBe(firstId)
    expect(mockedApi.replaceChannel).not.toHaveBeenCalled()
  })

  it('refuses to sign or PATCH when preflight returns a channel signed by a different wallet', async () => {
    mockedApi.getChannel.mockResolvedValue({
      dpVersion: '1.1.0',
      id: 'da9b19a8-ab56-4bfb-80ba-8643dd38ec0c',
      slug: 'preexisting',
      title: 'Preexisting',
      created: '2025-01-01T00:00:00Z',
      playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
      publisher: {
        name: 'Other',
        key: 'did:pkh:eip155:1:0xDeAd000000000000000000000000000000000001',
      },
      signatures: [
        {
          alg: 'eip191',
          kid: 'did:pkh:eip155:1:0xDeAd000000000000000000000000000000000001',
          ts: '2025-01-01T00:00:00Z',
          payload_hash: 'sha256:other',
          role: 'publisher',
          sig: 'other-sig',
        },
      ],
    })

    const signingModule = await import('@/lib/signing')
    const signSpy = signingModule.signDocument as unknown as ReturnType<typeof vi.fn>
    signSpy.mockClear()

    render(<ChannelForm />)
    fillFormAndPublish('Whatever', 'https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a')

    await waitFor(() => {
      const updateFailures = toastMock.mock.calls.filter(
        ([arg]) => arg?.title === 'Update failed',
      )
      expect(updateFailures.length).toBeGreaterThan(0)
    })

    expect(signSpy).not.toHaveBeenCalled()
    expect(mockedApi.replaceChannel).not.toHaveBeenCalled()
    expect(mockedApi.publishChannel).not.toHaveBeenCalled()
  })

  async function switchToJsonTabAndGetTextarea() {
    const jsonTab = screen.getByRole('tab', { name: /JSON/i })
    fireEvent.mouseDown(jsonTab)
    fireEvent.click(jsonTab)
    await waitFor(() => {
      const t = document.querySelector(
        'textarea[placeholder*="DP-1"]',
      ) as HTMLTextAreaElement | null
      expect(t).not.toBeNull()
    })
    return document.querySelector(
      'textarea[placeholder*="DP-1"]',
    ) as HTMLTextAreaElement
  }

  it('JSON-import "Use in a channel" prefill replaces a single-playlist template (no placeholder reaches the signed channel)', async () => {
    const prefill = 'https://feed.example/api/v1/playlists/prefill'
    const placeholder = 'https://feed.example/api/v1/playlists/PLACEHOLDER'

    mockedApi.getChannel.mockRejectedValue(
      new apiModule.FeedAPIError('not found', 404),
    )
    mockedApi.publishChannel.mockImplementation(async (c) => ({
      ...(c as Record<string, unknown>),
      slug: 'published-slug',
    }))

    render(<ChannelForm initialPlaylistsText={prefill} />)
    const jsonTextarea = await switchToJsonTabAndGetTextarea()

    // Single-playlist template: the placeholder URL should be auto-replaced
    // by the prefill so the signed channel only references the real playlist.
    const dropped = {
      dpVersion: '1.1.0',
      id: '896ee7a8-2589-49e8-811d-d674e4339411',
      title: 'Imported channel',
      version: '1.0.0',
      playlists: [placeholder],
      publisher: { name: 'Bob', key: TEST_WALLET_DID },
    }
    fireEvent.change(jsonTextarea, {
      target: { value: JSON.stringify(dropped, null, 2) },
    })

    // JSON editor reflects the replacement.
    await waitFor(() => {
      expect(jsonTextarea.value).toContain(prefill)
      expect(jsonTextarea.value).not.toContain(placeholder)
    })

    // And when the user publishes, the signed/posted body uses the prefill
    // exclusively — the placeholder never reaches the feed.
    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishChannel.mock.calls[0][0] as {
      playlists: string[]
    }
    expect(body.playlists).toEqual([prefill])
    expect(body.playlists).not.toContain(placeholder)
  })

  // parseChannelJson validates trimmed entries, so the signed body must carry the trimmed values too.
  it('JSON-tab publish signs trimmed playlist URIs', async () => {
    const url = 'https://feed.example/api/v1/playlists/a'
    mockedApi.getChannel.mockRejectedValue(
      new apiModule.FeedAPIError('not found', 404),
    )
    mockedApi.publishChannel.mockImplementation(async (c) => ({
      ...(c as Record<string, unknown>),
      slug: 'published-slug',
    }))

    render(<ChannelForm />)
    const jsonTextarea = await switchToJsonTabAndGetTextarea()
    fireEvent.change(jsonTextarea, {
      target: {
        value: JSON.stringify({
          dpVersion: '1.1.0',
          id: '10544fdb-6010-4198-823f-cee30e288e2a',
          title: 'Padded channel',
          version: '1.0.0',
          playlists: [`  ${url}\n`],
          publisher: { name: 'Bob', key: TEST_WALLET_DID },
        }),
      },
    })

    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishChannel.mock.calls[0][0] as { playlists: string[] }
    expect(body.playlists).toEqual([url])
  })

  it('JSON-import "Use in a channel" does NOT smuggle the prefill into a multi-playlist template', async () => {
    const prefill = 'https://feed.example/api/v1/playlists/prefill'
    const a = 'https://feed.example/api/v1/playlists/A'
    const b = 'https://feed.example/api/v1/playlists/B'

    render(<ChannelForm initialPlaylistsText={prefill} />)
    const jsonTextarea = await switchToJsonTabAndGetTextarea()

    const dropped = {
      dpVersion: '1.1.0',
      id: '896ee7a8-2589-49e8-811d-d674e4339411',
      title: 'Imported channel',
      version: '1.0.0',
      playlists: [a, b],
      publisher: { name: 'Bob', key: TEST_WALLET_DID },
    }
    fireEvent.change(jsonTextarea, {
      target: { value: JSON.stringify(dropped, null, 2) },
    })

    // playlists[] should be preserved as-is — the prefill must NOT be added
    // automatically, because dropping prefill alongside unrelated playlists
    // would silently change what the user signs.
    await waitFor(() => {
      const editorValue = jsonTextarea.value
      expect(editorValue).toContain(a)
      expect(editorValue).toContain(b)
      expect(editorValue).not.toContain(prefill)
    })

    // And a guidance toast tells the user to edit the JSON to add their playlist.
    const guidance = toastMock.mock.calls.find(
      ([arg]) => arg?.title === 'Edit the JSON to use your playlist',
    )
    expect(guidance).toBeTruthy()
  })

  it('playlist picker on the JSON tab appends to playlists[] in the JSON editor and the signed body', async () => {
    // The feed lists one playlist curated by the wallet, so the picker has something to show.
    mockedApi.listPlaylists.mockResolvedValue({
      items: [
        {
          id: '5920481f-44c3-4c75-8724-28e695533a75',
          slug: 'seeded-slug',
          title: 'Seeded Playlist',
          created: '2026-05-01T00:00:00Z',
          items: [],
          curators: [{ name: '', key: TEST_WALLET_DID }],
        },
      ],
      hasMore: false,
    })
    const expectedPickerUrl = apiModule.feedPlaylistResourceUrl('seeded-slug')

    mockedApi.getChannel.mockRejectedValue(
      new apiModule.FeedAPIError('not found', 404),
    )
    mockedApi.publishChannel.mockImplementation(async (c) => ({
      ...(c as Record<string, unknown>),
      slug: 'published',
    }))

    render(<ChannelForm />)
    fireEvent.change(screen.getByLabelText(/Title \*/i), {
      target: { value: 'Picker test channel' },
    })
    const publisherNameInput = document.querySelector(
      '#publisher-name',
    ) as HTMLInputElement
    fireEvent.change(publisherNameInput, { target: { value: 'Test Publisher' } })

    // Switch to JSON tab — the picker is supposed to update the JSON editor
    // even when the user is over there, not only when on the Form tab.
    const jsonTextarea = await switchToJsonTabAndGetTextarea()

    // Click the picker button for the seeded playlist.
    fireEvent.click(
      await screen.findByRole('button', { name: /Seeded Playlist/ }),
    )
    // The picker is fed by the wallet-filtered feed query, not local state.
    expect(mockedApi.listPlaylists).toHaveBeenCalledWith(
      expect.objectContaining({ curator: TEST_WALLET_DID, sort: 'desc' }),
    )

    // JSON editor reflects the appended URL.
    await waitFor(() => {
      expect(jsonTextarea.value).toContain(expectedPickerUrl)
    })

    // And when the user publishes, the signed/posted body includes that URL.
    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishChannel.mock.calls[0][0] as {
      playlists: string[]
    }
    expect(body.playlists).toContain(expectedPickerUrl)
  })

  it('edit-mode appendPlaylistUrl appends to the loaded channel and the PATCH body carries both URLs', async () => {
    // Channel exists with playlists=[oldUrl]. ChannelForm in edit mode with
    // appendPlaylistUrl=newUrl must wait for getChannel to resolve, merge
    // the URLs, and PATCH with both. This is the "Add to existing channel"
    // CTA flow wired by Dashboard.handleAddToExistingChannel.
    const oldUrl = 'https://feed.example/api/v1/playlists/637487c8-84f6-4d9a-8a63-8fab826509cf'
    const newUrl = 'https://feed.example/api/v1/playlists/just-published'

    mockedApi.getChannel.mockResolvedValue({
      dpVersion: '1.1.0',
      id: 'cb12bb0f-950a-420d-81cc-b2a04722d67d',
      slug: 'occupy',
      title: 'OCCUPY',
      version: '1.0.0',
      created: '2025-01-01T00:00:00Z',
      playlists: [oldUrl],
      publisher: { name: 'Test Publisher', key: TEST_WALLET_DID },
      signatures: [
        {
          alg: 'eip191',
          kid: TEST_WALLET_DID,
          ts: '2025-01-01T00:00:00Z',
          payload_hash: 'sha256:prior',
          role: 'publisher',
          sig: 'prior-sig',
        },
      ],
    })
    mockedApi.replaceChannel.mockImplementation(async (_id, body, _authorization) => ({
      ...(body as Record<string, unknown>),
      id: 'cb12bb0f-950a-420d-81cc-b2a04722d67d',
      slug: 'occupy',
    }))

    render(
      <ChannelForm
        editId="cb12bb0f-950a-420d-81cc-b2a04722d67d"
        appendPlaylistUrl={newUrl}
      />,
    )

    // Wait for the edit load to surface the appended URL in the playlists
    // textarea so we know the merge has happened before clicking publish.
    await waitFor(() => {
      const textarea = screen.getByLabelText(
        /Playlist URIs/i,
      ) as HTMLTextAreaElement
      expect(textarea.value).toContain(oldUrl)
      expect(textarea.value).toContain(newUrl)
    })

    fireEvent.click(screen.getByRole('button', { name: /Sign & update/i }))

    await waitFor(() => {
      expect(mockedApi.replaceChannel).toHaveBeenCalledTimes(1)
    })
    const [editId, body] = mockedApi.replaceChannel.mock.calls[0] as [
      string,
      { playlists: string[] },
    ]
    expect(editId).toBe('cb12bb0f-950a-420d-81cc-b2a04722d67d')
    expect(body.playlists).toEqual([oldUrl, newUrl])
  })

  // PR #30 review F4: a form edit must not drop publisher profile members the
  // form has no input for.
  // PR #30 review F7: switching wallet accounts must not drop a publisher
  // profile imported through the JSON tab (create has no loaded document).
  it('create keeps the JSON-imported publisher profile across a wallet account switch', async () => {
    mockedApi.getChannel.mockRejectedValue(new apiModule.FeedAPIError('not found', 404))
    mockedApi.publishChannel.mockImplementation(async (c) => c)

    render(<ChannelForm />)
    const jsonTextarea = await switchToJsonTabAndGetTextarea()
    fireEvent.change(jsonTextarea, {
      target: {
        value: JSON.stringify({
          dpVersion: '1.1.0',
          id: 'ff1bfd41-ddbf-4c5c-82fb-2c9f70a1fe11',
          title: 'Imported',
          version: '1.0.0',
          playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
          publisher: { name: 'Bob', key: TEST_WALLET_DID, location: 'Paris' },
        }),
      },
    })
    const formTab = screen.getByRole('tab', { name: /Form/i })
    fireEvent.mouseDown(formTab)
    fireEvent.click(formTab)
    await waitFor(() =>
      expect((screen.getByLabelText(/Title \*/i) as HTMLInputElement).value).toBe('Imported'),
    )

    wallet.address = '0x0000000000000000000000000000000000001234'
    try {
      // Any state change re-renders the form, which re-reads the new account.
      fireEvent.change(screen.getByLabelText(/Title \*/i), {
        target: { value: 'Imported 2' },
      })
      fireEvent.click(screen.getByRole('button', { name: /Check URLs/i }))
      fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
      await waitFor(() => expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1))
      const body = mockedApi.publishChannel.mock.calls[0][0] as {
        publisher: { location?: string }
      }
      expect(body.publisher.location).toBe('Paris')
    } finally {
      wallet.address = TEST_WALLET
    }
  })

  it('edit keeps a JSON-imported publisher profile across a wallet account switch', async () => {
    mockedApi.getChannel.mockResolvedValue({
      dpVersion: '1.1.0',
      id: '5a9355ad-f7ff-42fb-8dde-1fba20d4cdd1',
      slug: 'sw',
      title: 'Stored',
      version: '1.0.0',
      created: '2025-01-01T00:00:00Z',
      playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
      publisher: { name: 'Bob', key: TEST_WALLET_DID },
      signatures: [
        {
          alg: 'eip191',
          kid: TEST_WALLET_DID,
          ts: '2025-01-01T00:00:00Z',
          payload_hash: 'sha256:prior',
          role: 'publisher',
          sig: 'prior-sig',
        },
      ],
    })
    mockedApi.replaceChannel.mockImplementation(async (_id, body) => body)

    render(<ChannelForm editId="5a9355ad-f7ff-42fb-8dde-1fba20d4cdd1" />)
    await waitFor(() =>
      expect((screen.getByLabelText(/Title \*/i) as HTMLInputElement).value).toBe('Stored'),
    )
    const jsonTextarea = await switchToJsonTabAndGetTextarea()
    fireEvent.change(jsonTextarea, {
      target: {
        value: JSON.stringify({
          dpVersion: '1.1.0',
          id: '5a9355ad-f7ff-42fb-8dde-1fba20d4cdd1',
          slug: 'sw',
          title: 'Stored',
          version: '1.0.0',
          created: '2025-01-01T00:00:00Z',
          playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
          publisher: { name: 'Bob', key: TEST_WALLET_DID, location: 'Paris' },
        }),
      },
    })
    const formTab = screen.getByRole('tab', { name: /Form/i })
    fireEvent.mouseDown(formTab)
    fireEvent.click(formTab)

    wallet.address = '0x0000000000000000000000000000000000001234'
    try {
      // Any state change re-renders the form, which re-reads the new account
      // and re-fires the load effect.
      fireEvent.change(screen.getByLabelText(/Title \*/i), {
        target: { value: 'Renamed' },
      })
      await waitFor(() => expect(mockedApi.getChannel.mock.calls.length).toBeGreaterThan(1))
      await waitFor(() =>
        expect((screen.getByLabelText(/Title \*/i) as HTMLInputElement).value).toBe('Stored'),
      )
      fireEvent.click(screen.getByRole('button', { name: /Sign & update/i }))
      await waitFor(() => expect(mockedApi.replaceChannel).toHaveBeenCalledTimes(1))
      const body = mockedApi.replaceChannel.mock.calls[0][1] as {
        publisher: { location?: string }
      }
      expect(body.publisher.location).toBe('Paris')
    } finally {
      wallet.address = TEST_WALLET
    }
  })

  it('edit keeps the stored publisher profile (location, links)', async () => {
    mockedApi.getChannel.mockResolvedValue({
      dpVersion: '1.1.0',
      id: 'ab7157ab-ece0-44b1-8b5f-2c80db87d7a9',
      slug: 'profile',
      title: 'Profile',
      version: '1.0.0',
      created: '2025-01-01T00:00:00Z',
      playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
      publisher: {
        name: 'Test Publisher',
        key: TEST_WALLET_DID,
        location: 'Paris',
        links: [{ type: 'website', url: 'https://example.com' }],
      },
      signatures: [
        {
          alg: 'eip191',
          kid: TEST_WALLET_DID,
          ts: '2025-01-01T00:00:00Z',
          payload_hash: 'sha256:prior',
          role: 'publisher',
          sig: 'prior-sig',
        },
      ],
    })
    mockedApi.replaceChannel.mockImplementation(async (_id, body) => body)

    render(<ChannelForm editId="ab7157ab-ece0-44b1-8b5f-2c80db87d7a9" />)
    await waitFor(() => {
      expect((screen.getByLabelText(/Title \*/i) as HTMLInputElement).value).toBe('Profile')
    })
    fireEvent.change(screen.getByLabelText(/Title \*/i), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: /Sign & update/i }))

    await waitFor(() => expect(mockedApi.replaceChannel).toHaveBeenCalledTimes(1))
    const body = mockedApi.replaceChannel.mock.calls[0][1] as {
      publisher: { location?: string; links?: unknown[] }
    }
    expect(body.publisher.location).toBe('Paris')
    expect(body.publisher.links).toHaveLength(1)
  })

  it('shows the overwrite-specific error when an auto-overwrite PATCH is rejected (wrong wallet)', async () => {
    // Existing channel was previously signed by THIS wallet as publisher (so
    // the ownership gate passes); server then rejects the PATCH with 401.
    mockedApi.getChannel.mockResolvedValue({
      dpVersion: '1.1.0',
      id: 'da9b19a8-ab56-4bfb-80ba-8643dd38ec0c',
      slug: 'preexisting',
      title: 'Preexisting',
      created: '2025-01-01T00:00:00Z',
      playlists: ['https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a'],
      publisher: {
        name: 'Other',
        key: TEST_WALLET_DID,
      },
      signatures: [
        {
          alg: 'eip191',
          kid: TEST_WALLET_DID,
          ts: '2025-01-01T00:00:00Z',
          payload_hash: 'sha256:prior',
          role: 'publisher',
          sig: 'prior-sig',
        },
      ],
    })
    mockedApi.replaceChannel.mockRejectedValue(
      new apiModule.FeedAPIError('signature rejected', 401, 'unauthorized'),
    )

    render(<ChannelForm />)
    fillFormAndPublish('Whatever', 'https://feed.example/api/v1/playlists/b78f5766-11ec-46f9-8af3-ca654c22172a')

    await waitFor(() => {
      expect(mockedApi.replaceChannel).toHaveBeenCalledTimes(1)
    })

    await waitFor(() => {
      const updateFailureCalls = toastMock.mock.calls.filter(
        ([arg]) => arg?.title === 'Update failed',
      )
      expect(updateFailureCalls.length).toBeGreaterThan(0)
      const desc = updateFailureCalls[updateFailureCalls.length - 1][0]
        .description as string
      expect(desc).toMatch(/different wallet/i)
    })
  })

  it('playlist picker pages through the feed with "More playlists"', async () => {
    const owned = (id: string, title: string) => ({
      id,
      slug: `${id}-slug`,
      title,
      items: [],
      curators: [{ name: '', key: TEST_WALLET_DID }],
    })
    mockedApi.listPlaylists
      .mockResolvedValueOnce({ items: [owned('b78f5766-11ec-46f9-8af3-ca654c22172a', 'Newest')], hasMore: true, cursor: 'next-1' })
      .mockResolvedValueOnce({ items: [owned('p2', 'Older')], hasMore: false })

    render(<ChannelForm />)
    fireEvent.click(await screen.findByRole('button', { name: 'More playlists' }))

    expect(await screen.findByRole('button', { name: /Older/ })).toBeInTheDocument()
    expect(mockedApi.listPlaylists).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'next-1' }),
    )
    expect(screen.queryByRole('button', { name: 'More playlists' })).toBeNull()
  })

  it('playlist picker surfaces a feed failure with a retry that recovers', async () => {
    mockedApi.listPlaylists
      .mockRejectedValueOnce(new apiModule.FeedAPIError('bad request', 400))
      .mockResolvedValueOnce({
        items: [
          {
            id: 'b78f5766-11ec-46f9-8af3-ca654c22172a',
            slug: 'p1-slug',
            title: 'Recovered playlist',
            items: [],
            curators: [{ name: '', key: TEST_WALLET_DID }],
          },
        ],
        hasMore: false,
      })

    render(<ChannelForm />)
    expect(await screen.findByText(/Couldn't load your playlists from the feed/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: /Recovered playlist/ })).toBeInTheDocument()
    expect(screen.queryByText(/Couldn't load your playlists/)).toBeNull()
  })

  // Issue #20: this is the NODE near-miss. A channel signed by a domain key,
  // pasted into the JSON tab, used to be re-signed by the wallet with
  // `publisher.key` swapped and nothing asked.
  it('refuses to re-sign a channel signed by another key until the discard is confirmed', async () => {
    const DOMAIN_DID = 'did:key:z6MkExampleNodeDomainKey'
    mockedApi.getChannel.mockRejectedValue(new apiModule.FeedAPIError('not found', 404))
    mockedApi.publishChannel.mockImplementation(async (c) => c as Record<string, unknown>)

    render(<ChannelForm />)
    const jsonTextarea = await switchToJsonTabAndGetTextarea()
    fireEvent.change(jsonTextarea, {
      target: {
        value: JSON.stringify({
          id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          title: 'NODE / OCCUPY',
          version: '1.1.0',
          playlists: ['https://feed.example/api/v1/playlists/a'],
          publisher: { name: 'NODE', key: DOMAIN_DID },
          signatures: [
            {
              alg: 'ed25519',
              kid: DOMAIN_DID,
              ts: '2026-08-20T00:00:00Z',
              payload_hash: 'sha256:abc',
              role: 'publisher',
              sig: 'c2ln',
            },
          ],
        }),
      },
    })

    expect(screen.getByTestId('signed-import-notice')).toHaveTextContent(DOMAIN_DID)
    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(
        toastMock.mock.calls.some(([arg]) => /already signed/i.test(String(arg?.title ?? ''))),
      ).toBe(true)
    })
    expect(mockedApi.getChannel).not.toHaveBeenCalled()
    expect(mockedApi.publishChannel).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('checkbox', { name: /sign with my wallet/i }))
    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    await waitFor(() => {
      expect(mockedApi.publishChannel).toHaveBeenCalledTimes(1)
    })
    const body = mockedApi.publishChannel.mock.calls[0][0] as {
      publisher: { key: string }
      signatures: Array<{ kid: string }>
    }
    expect(body.signatures.map((sig) => sig.kid)).toEqual([TEST_WALLET_DID])
    expect(body.publisher.key).toBe(TEST_WALLET_DID)
  })
})
