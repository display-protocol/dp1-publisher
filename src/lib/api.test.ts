import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  FeedAPIError,
  friendlyPublishError,
  listChannels,
  listPlaylists,
  publishSignedDocument,
  validateItemSourceURI,
  validatePlaylistURI,
} from './api'

describe('validatePlaylistURI', () => {
  const originalEnv = { ...import.meta.env }

  beforeEach(() => {
    // Ensure production mode for most tests
    ;(import.meta.env as { DEV: boolean }).DEV = false
    delete (import.meta.env as Record<string, unknown>).VITE_DEBUG_MODE
  })

  afterEach(() => {
    // Restore original env
    ;(import.meta.env as { DEV: boolean }).DEV = originalEnv.DEV
    ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE =
      originalEnv.VITE_DEBUG_MODE
  })

  describe('protocol validation (production)', () => {
    it('allows https://', () => {
      const result = validatePlaylistURI('https://example.com/playlist.json')
      expect(result.valid).toBe(true)
    })

    // The feed fetches playlists[] over http(s) only (dp1-feed-v2 fetcher); ipfs:// would fail at publish.
    it('blocks ipfs://', () => {
      const result = validatePlaylistURI('ipfs://QmExample123')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('https://')
    })

    // WHATWG repairs these, but the raw (signed) string fails Go url.Parse / the feed fetcher.
    it.each([
      'https:/playlist.json',
      'https:example.com/playlist.json',
      'https:\\\\example.com/playlist.json',
      'https://example.com/%',
      'https://example.com/%ZZ',
      'https://example.com/a b.json',
      'https://example.com/a\tb.json',
    ])('blocks raw-syntax problem %j that new URL() would normalize', (uri) => {
      expect(validatePlaylistURI(uri).valid).toBe(false)
    })

    // WHATWG drops an empty userinfo, but Go still sees User != nil and the feed fetcher refuses it.
    it.each([
      'https://user:pass@example.com/playlist.json',
      'https://@example.com/playlist.json',
      'https://:@example.com/playlist.json',
    ])('blocks embedded credentials in %s', (uri) => {
      const result = validatePlaylistURI(uri)
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('credentials')
    })

    it('allows @ outside the authority', () => {
      expect(validatePlaylistURI('https://example.com/p/@curator.json').valid).toBe(true)
    })

    it('blocks http:// in production', () => {
      const result = validatePlaylistURI('http://example.com/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('https://')
    })

    it('blocks ftp://', () => {
      const result = validatePlaylistURI('ftp://example.com/file.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('https://')
    })

    it('blocks file://', () => {
      const result = validatePlaylistURI('file:///etc/passwd')
      expect(result.valid).toBe(false)
    })
  })

  describe('localhost blocking', () => {
    it('blocks localhost by name', () => {
      const result = validatePlaylistURI('https://localhost/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks LOCALHOST (case insensitive)', () => {
      const result = validatePlaylistURI('https://LOCALHOST/playlist.json')
      expect(result.valid).toBe(false)
    })
  })

  describe('IPv4 loopback blocking (127.0.0.0/8)', () => {
    it('blocks 127.0.0.1', () => {
      const result = validatePlaylistURI('https://127.0.0.1/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks 127.1.2.3', () => {
      const result = validatePlaylistURI('https://127.1.2.3/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 127.255.255.255', () => {
      const result = validatePlaylistURI('https://127.255.255.255/playlist.json')
      expect(result.valid).toBe(false)
    })
  })

  describe('IPv4 private range blocking (RFC1918)', () => {
    // 10.0.0.0/8
    it('blocks 10.0.0.1', () => {
      const result = validatePlaylistURI('https://10.0.0.1/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks 10.255.255.255', () => {
      const result = validatePlaylistURI('https://10.255.255.255/playlist.json')
      expect(result.valid).toBe(false)
    })

    // 172.16.0.0/12 (172.16.0.0 - 172.31.255.255)
    it('blocks 172.16.0.1', () => {
      const result = validatePlaylistURI('https://172.16.0.1/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 172.17.0.1 (Docker default)', () => {
      const result = validatePlaylistURI('https://172.17.0.1/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 172.31.255.255 (end of range)', () => {
      const result = validatePlaylistURI('https://172.31.255.255/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('allows 172.15.255.255 (just before range)', () => {
      const result = validatePlaylistURI('https://172.15.255.255/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows 172.32.0.0 (just after range)', () => {
      const result = validatePlaylistURI('https://172.32.0.0/playlist.json')
      expect(result.valid).toBe(true)
    })

    // CRITICAL: Verify fix for 172.2* false positive
    it('allows 172.200.0.1 (public IP, was incorrectly blocked)', () => {
      const result = validatePlaylistURI('https://172.200.0.1/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows 172.201.1.1 (public IP)', () => {
      const result = validatePlaylistURI('https://172.201.1.1/playlist.json')
      expect(result.valid).toBe(true)
    })

    // 192.168.0.0/16
    it('blocks 192.168.0.1', () => {
      const result = validatePlaylistURI('https://192.168.0.1/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 192.168.255.255', () => {
      const result = validatePlaylistURI('https://192.168.255.255/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('allows 192.167.0.1 (public)', () => {
      const result = validatePlaylistURI('https://192.167.0.1/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows 192.169.0.1 (public)', () => {
      const result = validatePlaylistURI('https://192.169.0.1/playlist.json')
      expect(result.valid).toBe(true)
    })
  })

  describe('IPv4 link-local blocking (169.254.0.0/16)', () => {
    it('blocks 169.254.0.1', () => {
      const result = validatePlaylistURI('https://169.254.0.1/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 169.254.169.254 (AWS metadata)', () => {
      const result = validatePlaylistURI('https://169.254.169.254/latest/meta-data/')
      expect(result.valid).toBe(false)
    })
  })

  describe('IPv4 current network blocking (0.0.0.0/8)', () => {
    it('blocks 0.0.0.0', () => {
      const result = validatePlaylistURI('https://0.0.0.0/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks 0.1.2.3', () => {
      const result = validatePlaylistURI('https://0.1.2.3/playlist.json')
      expect(result.valid).toBe(false)
    })
  })

  describe('IPv4 obfuscation attempts', () => {
    it('normalizes octal to decimal (0127 becomes 87)', () => {
      // Browser URL parser normalizes octal: 0127 (octal) = 87 (decimal)
      // Since 87.0.0.1 is a valid public IP, it should be allowed
      const result = validatePlaylistURI('https://0127.0.0.1/playlist.json')
      expect(result.valid).toBe(true) // Normalized to public IP
    })

    it('blocks octal-obfuscated loopback (0177.0.0.1 becomes 127.0.0.1)', () => {
      // Browser normalizes 0177 (octal) to 127 (decimal), which is loopback
      const result = validatePlaylistURI('https://0177.0.0.1/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks octal-obfuscated private IP (0300.0250.1.1 becomes 192.168.1.1)', () => {
      // Browser normalizes 0300 (octal) = 192, 0250 (octal) = 168
      const result = validatePlaylistURI('https://0300.0250.1.1/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('allows single zero', () => {
      const result = validatePlaylistURI('https://192.0.2.1/playlist.json')
      expect(result.valid).toBe(true)
    })
  })

  describe('IPv6 blocking', () => {
    it('blocks ::1 (loopback)', () => {
      const result = validatePlaylistURI('https://[::1]/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks 0:0:0:0:0:0:0:1 (loopback expanded)', () => {
      const result = validatePlaylistURI('https://[0:0:0:0:0:0:0:1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks :: (unspecified)', () => {
      const result = validatePlaylistURI('https://[::]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks fe80:: (link-local)', () => {
      const result = validatePlaylistURI('https://[fe80::1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks fc00:: (unique local)', () => {
      const result = validatePlaylistURI('https://[fc00::1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('blocks fd00:: (unique local)', () => {
      const result = validatePlaylistURI('https://[fd00::1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('allows public IPv6', () => {
      const result = validatePlaylistURI('https://[2001:db8::1]/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('blocks IPv4-mapped IPv6 with private IPv4 (::ffff:192.168.1.1)', () => {
      const result = validatePlaylistURI('https://[::ffff:192.168.1.1]/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks IPv4-mapped IPv6 with loopback (::ffff:127.0.0.1)', () => {
      const result = validatePlaylistURI('https://[::ffff:127.0.0.1]/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks IPv4-mapped IPv6 with private 10.x (::ffff:10.0.0.1)', () => {
      const result = validatePlaylistURI('https://[::ffff:10.0.0.1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('allows IPv4-mapped IPv6 with public IPv4 (::ffff:8.8.8.8)', () => {
      const result = validatePlaylistURI('https://[::ffff:8.8.8.8]/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('blocks IPv4-compatible IPv6 with private IPv4 (::192.168.1.1)', () => {
      // IPv4-compatible format (deprecated but still parsed): ::192.168.1.1 → ::c0a8:101
      const result = validatePlaylistURI('https://[::192.168.1.1]/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks IPv4-compatible IPv6 with loopback (::127.0.0.1)', () => {
      const result = validatePlaylistURI('https://[::127.0.0.1]/playlist.json')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Private/local')
    })

    it('blocks IPv4-compatible IPv6 with private 10.x (::10.0.0.1)', () => {
      const result = validatePlaylistURI('https://[::10.0.0.1]/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('allows IPv4-compatible IPv6 with public IPv4 (::8.8.8.8)', () => {
      const result = validatePlaylistURI('https://[::8.8.8.8]/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows public IPv6 with tail hextets resembling private IPv4 (2001:db8::c0a8:101)', () => {
      // Regression test: 2001:db8::c0a8:101 has tail hextets c0a8:101 (192.168.1.1 in hex)
      // but is NOT IPv4-compatible (doesn't start with ::), so should be allowed as normal public IPv6
      const result = validatePlaylistURI('https://[2001:db8::c0a8:101]/playlist.json')
      expect(result.valid).toBe(true)
    })
  })

  describe('valid public IPs and domains', () => {
    it('allows valid public IPv4', () => {
      const result = validatePlaylistURI('https://8.8.8.8/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows valid domain names', () => {
      const result = validatePlaylistURI('https://example.com/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows subdomains', () => {
      const result = validatePlaylistURI('https://cdn.example.com/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('allows domains with hyphens', () => {
      const result = validatePlaylistURI('https://my-domain.example.com/playlist.json')
      expect(result.valid).toBe(true)
    })
  })

  describe('invalid URI format', () => {
    it('rejects malformed URIs', () => {
      const result = validatePlaylistURI('not-a-uri')
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('Invalid URI')
    })

    it('rejects empty string', () => {
      const result = validatePlaylistURI('')
      expect(result.valid).toBe(false)
    })

    it('rejects URI with no hostname', () => {
      const result = validatePlaylistURI('https://')
      expect(result.valid).toBe(false)
    })
  })

  describe('debug mode', () => {
    it('allows http:// in debug mode', () => {
      ;(import.meta.env as { DEV: boolean }).DEV = true
      ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE = 'true'

      const result = validatePlaylistURI('http://localhost:3000/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('still blocks ipfs:// in debug mode', () => {
      ;(import.meta.env as { DEV: boolean }).DEV = true
      ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE = 'true'

      const result = validatePlaylistURI('ipfs://QmExample123')
      expect(result.valid).toBe(false)
    })

    it('still requires authority form in debug mode', () => {
      ;(import.meta.env as { DEV: boolean }).DEV = true
      ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE = 'true'

      expect(validatePlaylistURI('http:/localhost:3000/playlist.json').valid).toBe(false)
    })

    it('does not allow http:// when DEV is false', () => {
      ;(import.meta.env as { DEV: boolean }).DEV = false
      ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE = 'true'

      const result = validatePlaylistURI('http://localhost:3000/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('does not allow http:// when VITE_DEBUG_MODE is not true', () => {
      ;(import.meta.env as { DEV: boolean }).DEV = true
      ;(import.meta.env as { VITE_DEBUG_MODE?: string }).VITE_DEBUG_MODE = 'false'

      const result = validatePlaylistURI('http://localhost:3000/playlist.json')
      expect(result.valid).toBe(false)
    })
  })

  describe('edge cases', () => {
    it('handles URLs with ports', () => {
      const result = validatePlaylistURI('https://example.com:8080/playlist.json')
      expect(result.valid).toBe(true)
    })

    it('handles URLs with query params', () => {
      const result = validatePlaylistURI('https://example.com/playlist.json?v=1')
      expect(result.valid).toBe(true)
    })

    it('handles URLs with fragments', () => {
      const result = validatePlaylistURI('https://example.com/playlist.json#section')
      expect(result.valid).toBe(true)
    })

    it('blocks private IP with port', () => {
      const result = validatePlaylistURI('https://192.168.1.1:8080/playlist.json')
      expect(result.valid).toBe(false)
    })

    it('handles uppercase domain (normalized to lowercase)', () => {
      const result = validatePlaylistURI('https://EXAMPLE.COM/playlist.json')
      expect(result.valid).toBe(true)
    })
  })
})

// DP-1 core types items[].source as `format: uri` — any absolute URI, no scheme allow-list.
describe('validateItemSourceURI', () => {
  it.each([
    'https://cdn.example.com/art/index.html',
    'http://example.com/art.html',
    'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/index.html',
    'ar://bNbA3TEQVL60xlgCcqdz4ZPHFZ711cZ3hmkpGttDt_U',
    'file:///media/usb/art/index.html',
    'data:text/html;base64,PGgxPmhpPC9oMT4=',
    'eth://0xabc/1',
    'https://localhost:8080/art.html',
    'https://192.168.1.10/art.html',
  ])('allows %s', (uri) => {
    expect(validateItemSourceURI(uri)).toEqual({ valid: true })
  })

  it('is not affected by production-only playlist policy', () => {
    ;(import.meta.env as { DEV: boolean }).DEV = false
    expect(validateItemSourceURI('ipfs://QmExample123').valid).toBe(true)
  })

  it.each(['not-a-uri', '', '//example.com/a.html', '/relative/path.html', '1ab://x'])(
    'rejects relative or scheme-less %j',
    (uri) => {
      const result = validateItemSourceURI(uri)
      expect(result.valid).toBe(false)
      expect(result.reason).toMatch(/absolute URI/)
    }
  )

  it.each(['https://example.com/a b.html', 'https://example.com/a\tb', 'ipfs://Qm\nx'])(
    'rejects whitespace/control characters in %j',
    (uri) => {
      expect(validateItemSourceURI(uri).valid).toBe(false)
    }
  )

  it.each(['https://example.com/%', 'https://example.com/%ZZ', 'https://example.com/a%2G', 'ipfs://Qm%4'])(
    'rejects malformed percent-escape in %s',
    (uri) => {
      const result = validateItemSourceURI(uri)
      expect(result.valid).toBe(false)
      expect(result.reason).toContain('percent-escape')
    }
  )

  it('allows well-formed percent-escapes', () => {
    expect(validateItemSourceURI('https://example.com/a%20b%2Fc%e2%9c%93.html').valid).toBe(true)
  })

  it.each(['javascript:alert(1)', 'JavaScript:alert(1)'])('rejects %s (publisher policy)', (uri) => {
    const result = validateItemSourceURI(uri)
    expect(result.valid).toBe(false)
    expect(result.reason).toContain('javascript:')
  })
})

describe('friendlyPublishError', () => {
  // The feed answers a refused mutation with a specific ownership reason. Flattening every 403 into
  // "different wallet" replaces a correct diagnosis with a wrong one: the wallet is usually right and
  // already connected, so it sends the user to reconnect a wallet that would change nothing.
  describe('ownership failures keep the feed\'s reason', () => {
    it('describes exact-equality feeds neutrally, not as a removal', () => {
      // A feed still enforcing exact owner-set equality refuses ANY change, so this same message answers
      // an *addition* too. Removal-specific copy would tell that user to restore a key nothing is
      // missing — the opposite of what they did.
      const err = new FeedAPIError(
        'resource owner is immutable and cannot be changed',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/curators/i)
      expect(msg).toMatch(/no additions, no removals, no substitutions/i)
      expect(msg).not.toMatch(/would lose an owner|restore the missing/i)
      expect(msg).not.toMatch(/different wallet/i)
      expect(msg).toMatch(/resource owner is immutable and cannot be changed/)
    })

    it('keeps removal-specific copy for the removal rule only', () => {
      // The counterpart to the test above: this rule really is about removal, and additions are allowed,
      // so the copy that says so belongs here and nowhere else.
      const err = new FeedAPIError(
        'owners cannot be removed from a resource: did:key:z6MkfAgv',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/may add owners but never remove them/i)
      expect(msg).not.toMatch(/no additions, no removals, no substitutions/i)
    })

    it('names the removed owners when a replace drops one', () => {
      const err = new FeedAPIError(
        'owners cannot be removed from a resource: did:key:z6MkfAgv',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/did:key:z6MkfAgv/)
      expect(msg).not.toMatch(/different wallet/i)
    })

    it('explains a missing consent signature for an added owner', () => {
      const err = new FeedAPIError(
        'a new owner must sign the document in the owner role: did:pkh:eip155:1:0xabc',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/did:pkh:eip155:1:0xabc/)
      expect(msg).not.toMatch(/different wallet/i)
    })

    it('explains a non-owner role rather than blaming the wallet', () => {
      const err = new FeedAPIError(
        'request is not signed by an owner of the resource: an owner key signed with a non-owner role (did:key:z6MkfAgv signed as "agent"); the "curator" role is required',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/role/i)
      expect(msg).toMatch(/curator/i)
      expect(msg).not.toMatch(/different wallet/i)
    })

    it('uses the publisher role wording for channels', () => {
      const err = new FeedAPIError(
        'request is not signed by an owner of the resource: an owner key signed with a non-owner role (did:pkh:eip155:1:0xabc signed as "curator"); the "publisher" role is required',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'channel', 'update')
      expect(msg).toMatch(/publisher/i)
      expect(msg).not.toMatch(/different wallet/i)
    })

    it('keeps the feed reason for an ownership rule this mapping does not model', () => {
      // The whole mapping is coupled to the feed's wording, so the case that matters most is the one it
      // fails to recognize: a reworded rule, or a rule added later. That must degrade to "generic advice
      // plus the server's words", never to advice that hides them.
      const err = new FeedAPIError(
        'owner quorum not met: 2 of 3 owner signatures required',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/owner quorum not met: 2 of 3 owner signatures required/)
    })

    it('keeps the feed reason on an unrecognized create-mode rejection too', () => {
      const err = new FeedAPIError('signing key revoked at 2026-09-01', 401, 'unauthorized')
      const msg = friendlyPublishError(err, 'channel', 'create')
      expect(msg).toMatch(/signing key revoked at 2026-09-01/)
      expect(msg).toMatch(/signing failed/i)
    })

    it('keeps the detail when a reworded refusal reuses the not-an-owner prefix', () => {
      // The feed builds detailed refusals by suffixing the bare not-an-owner sentence, so a substring
      // test for "not signed by an owner" would treat this as already paraphrased and drop the suffix —
      // silently restoring the wrong-wallet advice for the case that most needs the detail. Wording here
      // is deliberately one the `non-owner role` matcher does not catch.
      const err = new FeedAPIError(
        'request is not signed by an owner of the resource: owner signed with role "agent"; curator role required',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/owner signed with role "agent"; curator role required/)
    })

    // Channels carry one owner in `publisher.key`; playlists carry many in `curators[].key`. Every
    // owner-set refusal must point at the key path, not the enclosing field — a publisher told to look at
    // `publisher` cannot tell whether the name, the url or the key is at fault. Role wording alone was
    // covered before, which left these three untested for channels.
    it('points a channel at publisher.key on an immutable owner set', () => {
      const err = new FeedAPIError('resource owner is immutable and cannot be changed', 403, 'forbidden')
      const msg = friendlyPublishError(err, 'channel', 'update')
      expect(msg).toMatch(/publisher\.key/)
      expect(msg).not.toMatch(/curators/)
    })

    it('points a channel at publisher.key when an owner would be removed', () => {
      const err = new FeedAPIError(
        'owners cannot be removed from a resource: did:pkh:eip155:1:0xabc',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'channel', 'update')
      expect(msg).toMatch(/publisher\.key/)
      expect(msg).not.toMatch(/curators/)
    })

    it('points a channel at publisher.key when a new owner has not consented', () => {
      const err = new FeedAPIError(
        'a new owner must sign the document in the owner role: did:pkh:eip155:1:0xabc',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'channel', 'update')
      expect(msg).toMatch(/publisher\.key/)
      expect(msg).toMatch(/publisher.*role|"publisher"/)
      expect(msg).not.toMatch(/curators/)
    })

    it('points a playlist at curators[].key on the same three refusals', () => {
      for (const reason of [
        'resource owner is immutable and cannot be changed',
        'owners cannot be removed from a resource: did:key:z6MkfAgv',
        'a new owner must sign the document in the owner role: did:key:z6MkfAgv',
      ]) {
        const msg = friendlyPublishError(new FeedAPIError(reason, 403, 'forbidden'), 'playlist', 'update')
        expect(msg).toMatch(/curators\[\]\.key/)
        expect(msg).not.toMatch(/publisher/)
      }
    })

    it('still reports a plain not-an-owner 403 as the wrong wallet', () => {
      // The one case the old copy was right about: no owner key signed at all.
      const err = new FeedAPIError(
        'request is not signed by an owner of the resource',
        403,
        'forbidden'
      )
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/different wallet/i)
    })
  })

  describe('wrong wallet', () => {
    it('uses overwrite-specific copy on update intent (401)', () => {
      const err = new FeedAPIError('signature rejected', 401, 'unauthorized')
      const msg = friendlyPublishError(err, 'playlist', 'update')
      expect(msg).toMatch(/different wallet/i)
      expect(msg).toMatch(/connect that wallet/i)
    })

    it('uses create-specific copy on create intent (401)', () => {
      const err = new FeedAPIError('signature rejected', 401, 'unauthorized')
      const msg = friendlyPublishError(err, 'playlist', 'create')
      expect(msg).toMatch(/signing failed/i)
      expect(msg).not.toMatch(/different wallet/i)
    })

    it('points at the curator field for playlists on create-mode failures', () => {
      const err = new FeedAPIError('signature rejected', 401, 'unauthorized')
      const msg = friendlyPublishError(err, 'playlist', 'create')
      expect(msg).toMatch(/curator/i)
      expect(msg).not.toMatch(/publisher/i)
    })

    it('points at the publisher field for channels on create-mode failures', () => {
      const err = new FeedAPIError('signature rejected', 401, 'unauthorized')
      const msg = friendlyPublishError(err, 'channel', 'create')
      expect(msg).toMatch(/publisher/i)
      expect(msg).not.toMatch(/curator/i)
    })

    it('treats "signature" in message body as auth failure regardless of status', () => {
      const err = new FeedAPIError('invalid signature for payload', 400, 'bad_request')
      expect(friendlyPublishError(err, 'channel', 'update')).toMatch(/different wallet/i)
    })
  })

  describe('duplicate-key collisions', () => {
    it('produces id-specific copy when slug is not mentioned', () => {
      const err = new FeedAPIError(
        'duplicate key value violates unique constraint "playlists_pkey"',
        409,
        'conflict'
      )
      const msg = friendlyPublishError(err, 'playlist', 'create')
      expect(msg).toMatch(/with this id already exists/i)
      expect(msg).toMatch(/upload again to overwrite/i)
      expect(msg).not.toMatch(/choose a different slug/i)
    })

    it('produces slug-specific copy when the constraint name mentions slug', () => {
      const err = new FeedAPIError(
        'duplicate key value violates unique constraint "channels_slug_key"',
        409,
        'conflict'
      )
      const msg = friendlyPublishError(err, 'channel', 'create')
      expect(msg).toMatch(/with this slug already exists/i)
      expect(msg).toMatch(/choose a different slug/i)
      expect(msg).not.toMatch(/upload again to overwrite/i)
    })

    it('catches Postgres SQLSTATE 23505 as duplicate-key', () => {
      const err = new FeedAPIError(
        'store: insert playlist: SQLSTATE 23505: duplicate value',
        500,
        'db_error'
      )
      const msg = friendlyPublishError(err, 'playlist', 'create')
      expect(msg).toMatch(/with this id already exists/i)
    })
  })

  describe('404 on update', () => {
    it('explains the document is no longer on the feed', () => {
      const err = new FeedAPIError('not found', 404, 'not_found')
      expect(friendlyPublishError(err, 'playlist', 'update')).toMatch(/no longer on the feed/i)
    })
  })

  describe('store-prefix stripping', () => {
    it('strips the "store: insert …" Postgres prefix from generic errors', () => {
      const err = new FeedAPIError('store: insert playlist: weird db hiccup', 500, 'db_error')
      const msg = friendlyPublishError(err, 'playlist', 'create')
      expect(msg).not.toMatch(/^store:/i)
      expect(msg).toMatch(/weird db hiccup/i)
    })
  })
})

describe('owner-filtered list queries', () => {
  const did = 'did:pkh:eip155:1:0x000000000000000000000000000000000000aBcD'
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: [], hasMore: false })))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function requestedUrl(): URL {
    return new URL(fetchMock.mock.calls[0][0] as string)
  }

  it('sends curator on GET /playlists with the key verbatim (feed match is case-sensitive)', async () => {
    await listPlaylists({ curator: did, sort: 'desc', limit: 50, cursor: 'c1' })
    const url = requestedUrl()
    expect(url.pathname).toBe('/api/v1/playlists')
    expect(url.searchParams.get('curator')).toBe(did)
    expect(url.searchParams.get('sort')).toBe('desc')
    expect(url.searchParams.get('limit')).toBe('50')
    expect(url.searchParams.get('cursor')).toBe('c1')
  })

  it('sends publisher and curator on GET /channels', async () => {
    await listChannels({ publisher: did, curator: did })
    const url = requestedUrl()
    expect(url.pathname).toBe('/api/v1/channels')
    expect(url.searchParams.get('publisher')).toBe(did)
    expect(url.searchParams.get('curator')).toBe(did)
  })

  it('omits owner filters when not given', async () => {
    await listChannels({})
    expect(requestedUrl().search).toBe('')
  })
})

describe('publishSignedDocument', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // Issue #20: the signatures cover what the signer's tooling emitted, so the
  // body must reach the feed without a parse/stringify round trip.
  it('POSTs the text byte for byte to the route for the kind', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'x' })))
    vi.stubGlobal('fetch', fetchMock)
    const text = '{\n  "title": "NODE",   "n": 1.0,\n  "signatures": [{"kid":"did:key:z6Mk"}]\n}\n'

    await publishSignedDocument('channel', text)
    await publishSignedDocument('playlist', text)

    const [channelUrl, channelInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(channelUrl).toMatch(/\/api\/v1\/channels$/)
    expect(channelInit.method).toBe('POST')
    expect(channelInit.body).toBe(text)
    expect((fetchMock.mock.calls[1] as unknown as [string])[0]).toMatch(/\/api\/v1\/playlists$/)
  })

  it('surfaces the feed\'s refusal as a FeedAPIError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'signature_verification_failed', message: 'bad sig' }), {
            status: 400,
          })
      )
    )
    await expect(publishSignedDocument('channel', '{}')).rejects.toMatchObject({
      name: 'FeedAPIError',
      status: 400,
      code: 'signature_verification_failed',
      message: 'bad sig',
    })
  })
})
