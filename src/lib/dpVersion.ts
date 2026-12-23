/**
 * Which `dpVersion` a playlist the publisher builds declares, and the DP-1 v1.2.0 rule that
 * decides it (core spec §6 "Network").
 *
 * `provenance.contract.chain` is a family (`evm`, `tezos`, …) and never names a network; v1.2.0
 * adds `chainId` (CAIP-2) for that. A document declaring `dpVersion` ≥ 1.2.0 MUST carry
 * `chainId` on every `evm` contract of an `onChain` or `seriesRegistry` provenance block. A
 * document that cannot meet that — an imported legacy playlist whose items say `chain: "evm"` and
 * nothing more — keeps declaring 1.1.0: we never raise its version, and never invent a network
 * for its items (only the signer can state one, and we do not know it).
 *
 * The one place we do not choose the version is a document that already declares ≥ 1.2.0. We
 * keep it rather than silently downgrade what the author wrote, and `chainIdValidationErrors`
 * blocks the publish if the items do not back it.
 */

import { CheckChainIDs } from 'dp1-js';
import type { PlaylistItem } from '@/types/dp1';

/** Version for a playlist whose `evm` contracts do not all name their network. */
export const DP_VERSION_LEGACY = '1.1.0';
/** First version whose producer rule requires `chainId` on `evm` contracts. */
export const DP_VERSION_CHAIN_ID = '1.2.0';

type ItemLike = Pick<PlaylistItem, 'provenance'>;

/**
 * Zero-based indexes of the items that break the v1.2.0 producer rule (dp1-js `CheckChainIDs`,
 * asked as of 1.2.0 so it answers for a document that has not declared a version yet).
 *
 * A blank `chainId` counts as missing here. dp1-js counts it as present and leaves it to the
 * schema, whose pattern errors do not tell an author what to do about it.
 */
export function itemsMissingChainId(
  items: readonly ItemLike[] | undefined
): number[] {
  return CheckChainIDs({ dpVersion: DP_VERSION_CHAIN_ID, items: items?.map(dropBlankChainId) }).map(
    (f) => f.index
  );
}

/** The item as dp1-js should judge it: a whitespace-only `chainId` names no network. */
function dropBlankChainId(item: ItemLike): ItemLike {
  const contract = item?.provenance?.contract;
  if (typeof contract?.chainId !== 'string' || contract.chainId.trim() !== '') return item;
  return { provenance: { ...item.provenance!, contract: { ...contract, chainId: undefined } } };
}

/**
 * Parse `x.y.z` into numbers; null for anything else (a prerelease included).
 *
 * Takes `unknown` because the version often comes straight from pasted or imported JSON, where
 * `"dpVersion": 1.2` is a number: that must read as "no usable version", not throw from inside a
 * form-preview effect and take the composer down with it.
 */
function parseVersion(v: unknown): [number, number, number] | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `v` is a plain `x.y.z` version at or above 1.2.0. */
export function declaresChainIdRule(v: unknown): v is string {
  const p = parseVersion(v);
  if (!p) return false;
  const [major, minor] = p;
  return major > 1 || (major === 1 && minor >= 2);
}

/**
 * The `dpVersion` to write for a playlist with these items.
 *
 * - `current` already ≥ 1.2.0 → `current`, unchanged (see the module comment).
 * - `current` not a plain `x.y.z` string (absent, a number from pasted JSON, garbage) → chosen
 *   from the items as below, so the built document always declares a valid version.
 * - every `evm` contract names its network → `1.2.0`.
 * - otherwise → `1.1.0`.
 */
export function selectPlaylistDpVersion(
  items: readonly ItemLike[] | undefined,
  current?: unknown
): string {
  if (declaresChainIdRule(current)) return current.trim();
  return itemsMissingChainId(items).length === 0
    ? DP_VERSION_CHAIN_ID
    : DP_VERSION_LEGACY;
}

/**
 * Publish-blocking errors for a playlist that declares ≥ 1.2.0 while some `evm` contract has no
 * `chainId`. The feed's schema cannot see this rule (a PlaylistItem is also validated on its own,
 * without a dpVersion), so a non-conforming document would otherwise be signed and accepted.
 */
export function chainIdValidationErrors(playlist: {
  dpVersion?: unknown;
  items?: readonly ItemLike[];
}): string[] {
  if (!declaresChainIdRule(playlist.dpVersion)) return [];
  const missing = itemsMissingChainId(playlist.items);
  if (missing.length === 0) return [];
  const which = missing.map((i) => `#${i + 1}`).join(', ');
  return [
    `This playlist declares dpVersion ${playlist.dpVersion}, which requires every Ethereum-family ` +
      `(chain "evm") contract to name its network in provenance.contract.chainId, e.g. "eip155:1". ` +
      `Item${missing.length > 1 ? 's' : ''} ${which} ${missing.length > 1 ? 'have' : 'has'} none. ` +
      `Add the chainId, or set dpVersion to ${DP_VERSION_LEGACY}.`,
  ];
}
