// Sibling keys for the action layer (contract §1 positions): new keys are computed among
// non-trashed siblings in (position, id) order, re-spacing neighbours when a gap has no key.
import { generateNKeysBetween } from 'fractional-indexing';
import type { Area, Item } from '../contract.ts';
import { comparePosition, siblings, type Placement } from '../model/tree.ts';

export interface Keyed {
  id: string;
  position: string;
}

/** A key for a row being placed, plus new keys for neighbours that had to move to make room. */
export interface Slot {
  position: string;
  respace: Keyed[];
}

/** Non-deleted items in a placement, in sibling order, leaving out `exceptId`. */
export function liveSiblings(
  items: Record<string, Item>,
  placement: Placement,
  exceptId?: string,
): Item[] {
  return siblings(items, placement).filter((i) => i.deleted_at === null && i.id !== exceptId);
}

/** Non-deleted areas under `parentId` (null = top level) in sibling order, leaving out `exceptId`. */
export function liveAreas(
  areas: Record<string, Area>,
  parentId: string | null,
  exceptId?: string,
): Area[] {
  return Object.values(areas)
    .filter((a) => a.deleted_at === null && a.parent_id === parentId && a.id !== exceptId)
    .sort(comparePosition);
}

/** The placement an item sits in, as a `move` command names it. */
export function placementOf(item: Item): Placement {
  return item.parent_id !== null
    ? { parent_id: item.parent_id, area_id: null }
    : { parent_id: null, area_id: item.area_id };
}

/** Index after sibling `after` (outliner Enter), or the end; null when `after` is not listed. */
export function insertionIndex(
  ordered: readonly Keyed[],
  after: string | undefined,
): number | null {
  if (after === undefined) return ordered.length;
  const at = ordered.findIndex((r) => r.id === after);
  return at < 0 ? null : at + 1;
}

/**
 * The key for a row inserted at `index` of `ordered` (sibling order, the row itself left out). When
 * the neighbours leave no gap (equal keys) or a key cannot bound `generateKeyBetween`, the window
 * of neighbours around the gap widens one step per side until it can be re-keyed in order; only
 * siblings whose key actually changes are listed in `respace`.
 */
export function keyAt(ordered: readonly Keyed[], index: number): Slot {
  let lo = index;
  let hi = index;
  for (;;) {
    // The window holds ordered[lo..index-1], the new row, ordered[index..hi-1]. With lo = 0 and
    // hi = ordered.length both bounds are null, which always yields keys.
    const keys = keysBetween(
      ordered[lo - 1]?.position ?? null,
      ordered[hi]?.position ?? null,
      hi - lo + 1,
    );
    if (keys) {
      const window = [...ordered.slice(lo, index), null, ...ordered.slice(index, hi)];
      const slot: Slot = { position: '', respace: [] };
      keys.forEach((key, k) => {
        const row = window[k];
        if (row === null) slot.position = key;
        else if (row && row.position !== key) slot.respace.push({ id: row.id, position: key });
      });
      return slot;
    }
    lo = Math.max(0, lo - 1);
    hi = Math.min(ordered.length, hi + 1);
  }
}

function keysBetween(a: string | null, b: string | null, n: number): string[] | null {
  // generateKeyBetween silently swaps reversed bounds and throws on equal ones: both mean no gap.
  if (a !== null && b !== null && a >= b) return null;
  try {
    return generateNKeysBetween(a, b, n);
  } catch {
    return null;
  }
}
