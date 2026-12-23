import { describe, expect, it } from 'vitest';
import {
  DP_VERSION_CHAIN_ID,
  DP_VERSION_LEGACY,
  chainIdValidationErrors,
  declaresChainIdRule,
  itemsMissingChainId,
  selectPlaylistDpVersion,
} from '@/lib/dpVersion';
import type { PlaylistItem } from '@/types/dp1';

const item = (provenance?: PlaylistItem['provenance']): PlaylistItem => ({
  source: 'https://example.com/a',
  ...(provenance ? { provenance } : {}),
});
const evm = (
  type: 'onChain' | 'seriesRegistry' | 'offChainURI',
  chainId?: string
) =>
  item({
    type,
    contract: {
      chain: 'evm',
      ...(chainId !== undefined ? { chainId: chainId as `${string}:${string}` } : {}),
    },
  });

describe('itemsMissingChainId', () => {
  it('counts a blank chainId as missing', () => {
    expect(itemsMissingChainId([evm('onChain', '  ' as `${string}:${string}`)])).toEqual([0])
  })

  it('flags evm onChain and seriesRegistry contracts without a chainId, and nothing else', () => {
    const items = [
      evm('onChain', 'eip155:8453'), // 0: names its network
      evm('onChain'), // 1: missing
      evm('seriesRegistry'), // 2: missing
      evm('offChainURI'), // 3: not minted yet; RECOMMENDED only
      item({ type: 'onChain', contract: { chain: 'tezos' } }), // 4: RECOMMENDED only
      item(), // 5: no provenance
      item({ type: 'onChain' }), // 6: no contract
    ];
    expect(itemsMissingChainId(items)).toEqual([1, 2]);
  });
});

describe('selectPlaylistDpVersion', () => {
  it('writes 1.2.0 when every evm contract names its network', () => {
    expect(selectPlaylistDpVersion([evm('onChain', 'eip155:1'), item()])).toBe(
      '1.2.0'
    );
    expect(selectPlaylistDpVersion([])).toBe('1.2.0');
  });

  it('keeps a legacy playlist on 1.1.0, including one that declared an older version', () => {
    expect(selectPlaylistDpVersion([evm('onChain')])).toBe('1.1.0');
    expect(selectPlaylistDpVersion([evm('onChain')], '1.1.0')).toBe('1.1.0');
    expect(selectPlaylistDpVersion([evm('onChain')], '1.0.0')).toBe('1.1.0');
  });

  it('raises an imported 1.1.0 playlist once every evm contract names its network', () => {
    expect(selectPlaylistDpVersion([evm('onChain', 'eip155:1')], '1.1.0')).toBe(
      '1.2.0'
    );
  });

  it('never downgrades a declared 1.2.0 or later, even when the items do not back it', () => {
    expect(selectPlaylistDpVersion([evm('onChain')], '1.2.0')).toBe('1.2.0');
    expect(selectPlaylistDpVersion([evm('onChain')], ' 1.3.0 ')).toBe('1.3.0');
    expect(selectPlaylistDpVersion([evm('onChain')], '2.0.0')).toBe('2.0.0');
  });
});

describe('declaresChainIdRule', () => {
  it('reads plain x.y.z only', () => {
    expect(declaresChainIdRule('1.2.0')).toBe(true);
    expect(declaresChainIdRule('1.10.0')).toBe(true);
    expect(declaresChainIdRule('1.1.9')).toBe(false);
    expect(declaresChainIdRule('1.2.0-rc.1')).toBe(false);
    expect(declaresChainIdRule(undefined)).toBe(false);
    expect(declaresChainIdRule('v1.2.0')).toBe(false);
  });
});

describe('chainIdValidationErrors', () => {
  it('is silent below 1.2.0 and when the rule holds', () => {
    expect(
      chainIdValidationErrors({ dpVersion: '1.1.0', items: [evm('onChain')] })
    ).toEqual([]);
    expect(
      chainIdValidationErrors({
        dpVersion: '1.2.0',
        items: [evm('onChain', 'eip155:1')],
      })
    ).toEqual([]);
  });

  it('names the offending items when a 1.2.0 playlist breaks the rule', () => {
    const [msg] = chainIdValidationErrors({
      dpVersion: '1.2.0',
      items: [
        evm('onChain', 'eip155:1'),
        evm('onChain'),
        evm('seriesRegistry'),
      ],
    });
    expect(msg).toMatch(/Items #2, #3 have none/);
    expect(msg).toMatch(/set dpVersion to 1\.1\.0/);
  });
});

describe('non-string dpVersion from pasted JSON', () => {
  // `"dpVersion": 1.2` survives the import helpers as a number. It must read as "no usable
  // version", never throw: the form-preview effect calls these on every edit.
  const evmNoChainId = [
    {
      provenance: {
        type: 'onChain' as const,
        contract: { chain: 'evm' as const },
      },
    },
  ];
  const evmWithChainId = [
    {
      provenance: {
        type: 'onChain' as const,
        contract: { chain: 'evm' as const, chainId: 'eip155:1' as const },
      },
    },
  ];

  it.each([1.2, 2, null, {}, [], true])(
    'selectPlaylistDpVersion(%p) chooses from the items',
    (v) => {
      expect(() => selectPlaylistDpVersion(evmNoChainId, v)).not.toThrow();
      expect(selectPlaylistDpVersion(evmNoChainId, v)).toBe(DP_VERSION_LEGACY);
      expect(selectPlaylistDpVersion(evmWithChainId, v)).toBe(
        DP_VERSION_CHAIN_ID
      );
    }
  );

  it.each([1.2, 2, null, {}])(
    'declaresChainIdRule(%p) is false and chainIdValidationErrors is empty',
    (v) => {
      expect(declaresChainIdRule(v)).toBe(false);
      expect(
        chainIdValidationErrors({ dpVersion: v, items: evmNoChainId })
      ).toEqual([]);
    }
  );
});
