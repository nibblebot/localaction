// Tree and Trash helpers over the client's table maps (contract §2 "Invariants" and "Trash").
// Shared by the sync engine (optimistic apply) and the view engine; pure, no Solid reactivity.
import type { Area, Conflict, Item, Person, View } from '../contract.ts';

export interface Tables {
  areas: Record<string, Area>;
  items: Record<string, Item>;
  people: Record<string, Person>;
  views: Record<string, View>;
  conflicts: Record<string, Conflict>;
}

export function emptyTables(): Tables {
  return { areas: {}, items: {}, people: {}, views: {}, conflicts: {} };
}

/** Byte-order comparison used for every sibling ordering: (position, id). */
export function comparePosition(
  a: { position: string; id: string },
  b: { position: string; id: string },
): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/** Ancestors of an item, nearest first. Stops at a missing parent; guards against cycles. */
export function ancestors(items: Record<string, Item>, item: Item): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>([item.id]);
  let parentId = item.parent_id;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = items[parentId];
    if (!parent) break;
    out.push(parent);
    seen.add(parent.id);
    parentId = parent.parent_id;
  }
  return out;
}

/** The root of an item's tree (the item itself when it is a root). */
export function rootOf(items: Record<string, Item>, item: Item): Item {
  const chain = ancestors(items, item);
  return chain[chain.length - 1] ?? item;
}

/** The area an item belongs to through its root; null means Inbox. */
export function effectiveAreaId(items: Record<string, Item>, item: Item): string | null {
  return rootOf(items, item).area_id;
}

/** True when `id` is `ancestorId` or one of its descendants. */
export function isSelfOrDescendant(
  items: Record<string, Item>,
  id: string,
  ancestorId: string,
): boolean {
  if (id === ancestorId) return true;
  const item = items[id];
  return item ? ancestors(items, item).some((a) => a.id === ancestorId) : false;
}

/** An item is in Trash when it, an ancestor, or its root's area is deleted. */
export function isItemInTrash(tables: Pick<Tables, 'areas' | 'items'>, item: Item): boolean {
  if (item.deleted_at !== null) return true;
  const chain = ancestors(tables.items, item);
  if (chain.some((a) => a.deleted_at !== null)) return true;
  const areaId = (chain[chain.length - 1] ?? item).area_id;
  if (areaId === null) return false;
  const area = tables.areas[areaId];
  return area !== undefined && area.deleted_at !== null;
}

export interface Placement {
  parent_id: string | null;
  area_id: string | null;
}

/** Items sharing a placement (deleted included), in sibling order. */
export function siblings(items: Record<string, Item>, placement: Placement): Item[] {
  return Object.values(items)
    .filter((i) =>
      placement.parent_id !== null
        ? i.parent_id === placement.parent_id
        : i.parent_id === null && i.area_id === placement.area_id,
    )
    .sort(comparePosition);
}

/** Children of an item, in sibling order (deleted included). */
export function children(items: Record<string, Item>, parentId: string): Item[] {
  return siblings(items, { parent_id: parentId, area_id: null });
}
