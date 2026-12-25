import type { Entity } from '@/types/dp1'

/**
 * A DP-1 Entity (core ref-manifest `$defs/Entity`) as it is signed: every member the document or
 * form holds is kept. Only two adjustments, both for the blank inputs of an untouched form row:
 * `name` is always present, and a blank `key` / `url` (which says nothing) is left out.
 *
 * No list of known members here on purpose. A copy of the feed's model used to erase whatever it
 * did not know (`alias`, `ref`, `slug`) before signing. The schema check and the feed refuse what
 * they do not accept, visibly; this module never removes it.
 */
export function entityWire(e: Entity): Entity {
  // Not an entity at all: left as written, for validation to refuse.
  if (!e || typeof e !== 'object' || Array.isArray(e)) return e
  const out: Record<string, unknown> = { ...e }
  if (out.name === undefined) out.name = ''
  for (const k of ['key', 'url'] as const) {
    const v = out[k]
    if (v === undefined || (typeof v === 'string' && v.trim() === '')) delete out[k]
  }
  if (typeof out.url === 'string') out.url = out.url.trim()
  return out as unknown as Entity
}
