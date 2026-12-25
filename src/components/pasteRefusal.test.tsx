import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import PlaylistForm from './PlaylistForm'
import ChannelForm from './ChannelForm'
import { parseReviewDocument } from '@/lib/reviewDocument'

vi.mock('wagmi', () => {
  const address = '0x000000000000000000000000000000000000aBcD'
  return {
    useAccount: () => ({ address }),
    useWalletClient: () => ({ data: { account: { address } } }),
  }
})

const toastMock = vi.fn()
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: toastMock }) }))

const forms = {
  playlist: {
    element: <PlaylistForm extensionsState="on" />,
    base: '"title":"Pasted","items":[{"source":"https://a.example/x"}]',
  },
  channel: {
    element: (
      <QueryClientProvider client={new QueryClient()}>
        <ChannelForm />
      </QueryClientProvider>
    ),
    base: '"title":"Pasted","playlists":["https://a.example/api/v1/playlists/x"]',
  },
}

const cases = [
  ['"title":"Again"', 'Refused: duplicate member name in JSON: "title".'],
  ['"curators":"x"', 'curators must be array.'],
  ['"curators":[null]', 'curators[0] must be object.'],
  // Also caught by a form's own checks: the type refusal comes first, as on `#/sign`.
  ['"slug":5', 'slug must be string.'],
] as const

afterEach(() => {
  cleanup()
  toastMock.mockClear()
})

it('gives a wrong-typed title the same reason as the sign page', () => {
  render(forms.playlist.element)
  fireEvent.mouseDown(screen.getByRole('tab', { name: /JSON/i }))
  const text = '{"title":5,"items":[{"source":"https://a.example/x"}]}'
  fireEvent.change(screen.getByPlaceholderText(/paste DP-1 JSON/i), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
  expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ description: 'title must be string.' }))
  expect(parseReviewDocument(text, { extensionsEnabled: true })).toEqual({ error: 'title must be string.' })
})

describe.each(['playlist', 'channel'] as const)('%s form JSON tab', (kind) => {
  it.each(cases)('refuses %s, says why and keeps the page up', (member, message) => {
    const { element, base } = forms[kind]
    render(element)
    fireEvent.mouseDown(screen.getByRole('tab', { name: /JSON/i }))
    fireEvent.change(screen.getByPlaceholderText(/paste DP-1 JSON/i), {
      target: { value: `{${base},${member}}` },
    })
    expect(screen.getByRole('alert').textContent).toBe(message)

    fireEvent.click(screen.getByRole('button', { name: /Sign & publish/i }))
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ description: message }))

    // The refused document never reached form state.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Form/i }))
    expect(screen.getByLabelText(/Title \*/i)).toHaveProperty('value', '')
  })
})
