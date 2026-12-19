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

/** An area is in Trash when it or its parent area is deleted. Stops at a missing parent. */
export function isAreaInTrash(areas: Record<string, Area>, area: Area): boolean {
  const seen = new Set<string>();
  let row: Area | undefined = area;
  while (row !== undefined && !seen.has(row.id)) {
    if (row.deleted_at !== null) return true;
    seen.add(row.id);
    row = row.parent_id === null ? undefined : areas[row.parent_id];
  }
  return false;
}

/** The areas under `parentId`, in sibling order, deleted ones included. */
export function subAreas(areas: Record<string, Area>, parentId: string): Area[] {
  return Object.values(areas)
    .filter((a) => a.parent_id === parentId)
    .sort(comparePosition);
}

/**
 * Every area, deleted ones included, in outline order: each top-level area by (position, id)
 * followed by its sub-areas by (position, id). An area whose parent is missing counts as top-level.
 */
export function areaOutline(areas: Record<string, Area>): Area[] {
  const all = Object.values(areas);
  const byParent = new Map<string, Area[]>();
  const top: Area[] = [];
  for (const area of all) {
    if (area.parent_id !== null && areas[area.parent_id] !== undefined) {
      const bucket = byParent.get(area.parent_id);
      if (bucket) bucket.push(area);
      else byParent.set(area.parent_id, [area]);
    } else {
      top.push(area);
    }
  }
  const out: Area[] = [];
  for (const area of top.sort(comparePosition)) {
    out.push(area, ...(byParent.get(area.id)?.sort(comparePosition) ?? []));
  }
  return out;
}

/** `[parent, area]` for a sub-area whose parent is present, else `[area]`. */
export function areaPath(areas: Record<string, Area>, area: Area): Area[] {
  const parent = area.parent_id === null ? undefined : areas[area.parent_id];
  return parent ? [parent, area] : [area];
}

/** An item is in Trash when it, an ancestor, or its root's area (see `isAreaInTrash`) is deleted. */
export function isItemInTrash(tables: Pick<Tables, 'areas' | 'items'>, item: Item): boolean {
  if (item.deleted_at !== null) return true;
  const chain = ancestors(tables.items, item);
  if (chain.some((a) => a.deleted_at !== null)) return true;
  const areaId = (chain[chain.length - 1] ?? item).area_id;
  if (areaId === null) return false;
  const area = tables.areas[areaId];
  return area !== undefined && isAreaInTrash(tables.areas, area);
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
