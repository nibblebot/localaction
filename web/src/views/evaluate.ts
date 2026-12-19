// View evaluation (contract §9): scope → filter → status hiding → rendering forest → groups → sort.
import type { Item, Status, ViewFilter, ViewScope } from '../contract.ts';
import {
  ancestors,
  effectiveAreaId,
  isItemInTrash,
  isSelfOrDescendant,
  type Tables,
} from '../model/tree.ts';
import { isValidDay, resolveDateExpr } from './dates.ts';
import { grouping, partition } from './group.ts';
import { compareEntities, compareNodes } from './sort.ts';
import type { EntityRow, OutlineNode, ViewContext, ViewDef, ViewResult } from './types.ts';

/**
 * Evaluates a view over the client's tables.
 *
 * - Scope picks the items considered; every scope but `trash` leaves out items in Trash. An `area`
 *   scope takes the items whose root is in that area or in one of its sub-areas.
 * - Each filter key narrows (logical AND). A date range resolves against `ctx.today` and excludes
 *   undated items; a bound that does not resolve matches nothing.
 * - A `done` or `backlog` ancestor hides its subtree unless `filter.status` allows that status
 *   (no `status` key allows every status). Every ancestor counts, including an `item` scope's
 *   header and the items above it.
 * - The items that pass scope and filter are the matches. A match brings its subtree along:
 *   every descendant not in Trash or hidden by status nests under its parent, matching or not,
 *   except a done or backlog one whose status `filter.status` leaves out. A displayed item with
 *   no displayed ancestor is a top-level row. `group_by` partitions top-level rows; empty groups
 *   are omitted. `sort` orders top-level rows within a group and the children of every row.
 * - `trash` lists the rows of `areas`, `items`, and `people` whose own `deleted_at` is set, flat,
 *   without status hiding. An area or person has no status, so a `status` key excludes it;
 *   `date` and `assignee` treat it as having none; `text` searches an area's name and body and a
 *   person's name. Items group per `group_by`; areas and people follow in `Areas` and `People`
 *   groups.
 *
 * @throws RangeError when `ctx.today` is not a real `YYYY-MM-DD` day.
 */
export function evaluateView(def: ViewDef, tables: Tables, ctx: ViewContext): ViewResult {
  if (!isValidDay(ctx.today)) throw new RangeError(`not a calendar day: ${ctx.today}`);
  const filter = compileFilter(def.filter, ctx.today);
  const { specs, keyOf } = grouping(def.group_by, tables, ctx.today);

  if (def.scope.type === 'trash') {
    const rows: EntityRow[] = [];
    for (const row of Object.values(tables.areas)) {
      if (row.deleted_at !== null && matchesOther(filter, [row.name, row.body])) {
        rows.push({ table: 'areas', row });
      }
    }
    for (const row of Object.values(tables.items)) {
      if (row.deleted_at !== null && matchesItem(filter, row)) rows.push({ table: 'items', row });
    }
    for (const row of Object.values(tables.people)) {
      if (row.deleted_at !== null && matchesOther(filter, [row.name])) {
        rows.push({ table: 'people', row });
      }
    }
    const ungrouped = def.group_by === 'none';
    const trashSpecs = ungrouped
      ? specs
      : [...specs, { key: 'areas', label: 'Areas' }, { key: 'people', label: 'People' }];
    const trashKey = (entry: EntityRow): string => {
      if (entry.table === 'items') return keyOf(entry.row);
      return ungrouped ? 'all' : entry.table;
    };
    return {
      type: 'trash',
      groups: partition(rows, trashSpecs, trashKey, compareEntities(def.sort)),
    };
  }

  const scope = def.scope;
  const items = tables.items;
  const shown = new Map<string, OutlineNode>();
  for (const item of Object.values(items)) {
    if (
      inScope(scope, tables, item) &&
      !isItemInTrash(tables, item) &&
      matchesItem(filter, item) &&
      !hiddenByStatus(items, item, filter.status)
    ) {
      shown.set(item.id, { item, children: [] });
    }
  }
  for (const item of Object.values(items)) {
    if (
      !shown.has(item.id) &&
      statusShows(item.status, filter.status) &&
      ancestors(items, item).some((a) => shown.has(a.id)) &&
      !isItemInTrash(tables, item) &&
      !hiddenByStatus(items, item, filter.status)
    ) {
      shown.set(item.id, { item, children: [] });
    }
  }

  const topLevel: OutlineNode[] = [];
  for (const node of shown.values()) {
    const parent = ancestors(items, node.item).find((a) => shown.has(a.id));
    const parentNode = parent && shown.get(parent.id);
    if (parentNode) parentNode.children.push(node);
    else topLevel.push(node);
  }
  const compare = compareNodes(def.sort);
  for (const node of shown.values()) node.children.sort(compare);

  return {
    type: 'outline',
    header: headerOf(scope, tables),
    groups: partition(topLevel, specs, (node) => keyOf(node.item), compare),
  };
}

function inScope(
  scope: Exclude<ViewScope, { type: 'trash' }>,
  tables: Tables,
  item: Item,
): boolean {
  switch (scope.type) {
    case 'all':
      return true;
    case 'inbox':
      return effectiveAreaId(tables.items, item) === null;
    case 'area': {
      const areaId = effectiveAreaId(tables.items, item);
      return (
        areaId !== null && (areaId === scope.id || tables.areas[areaId]?.parent_id === scope.id)
      );
    }
    case 'item':
      return item.id !== scope.id && isSelfOrDescendant(tables.items, item.id, scope.id);
    case 'person':
      return item.assignee_id === scope.id;
  }
}

function headerOf(scope: ViewScope, tables: Tables): EntityRow | null {
  switch (scope.type) {
    case 'area': {
      const row = tables.areas[scope.id];
      return row ? { table: 'areas', row } : null;
    }
    case 'item': {
      const row = tables.items[scope.id];
      return row ? { table: 'items', row } : null;
    }
    case 'person': {
      const row = tables.people[scope.id];
      return row ? { table: 'people', row } : null;
    }
    default:
      return null;
  }
}

/** Open always shows; `done` and `backlog` show when `filter.status` allows them (no key: all). */
function statusShows(status: Status, allowed: ReadonlySet<Status> | null): boolean {
  return status === 'open' || allowed === null || allowed.has(status);
}

function hiddenByStatus(
  items: Tables['items'],
  item: Item,
  allowed: ReadonlySet<Status> | null,
): boolean {
  if (allowed === null) return false;
  return ancestors(items, item).some((a) => !statusShows(a.status, allowed));
}

/** A filter with its date range resolved and its lists turned into sets; null = key absent. */
interface CompiledFilter {
  status: ReadonlySet<Status> | null;
  date: ((date: string | null) => boolean) | null;
  assignee: ((assigneeId: string | null) => boolean) | null;
  text: ((texts: string[]) => boolean) | null;
}

function compileFilter(filter: ViewFilter, today: string): CompiledFilter {
  const needle = filter.text?.toLowerCase();
  return {
    status: filter.status ? new Set(filter.status) : null,
    date: compileDate(filter.date, today),
    assignee: compileAssignee(filter.assignee),
    text:
      needle === undefined
        ? null
        : (texts) => texts.some((text) => text.toLowerCase().includes(needle)),
  };
}

function compileDate(
  date: ViewFilter['date'],
  today: string,
): ((date: string | null) => boolean) | null {
  if (date === undefined) return null;
  if (date === 'none') return (d) => d === null;
  if (date === 'any') return (d) => d !== null;
  const from = date.from === undefined ? undefined : resolveDateExpr(date.from, today);
  const to = date.to === undefined ? undefined : resolveDateExpr(date.to, today);
  if (from === null || to === null) return () => false;
  return (d) => d !== null && (from === undefined || d >= from) && (to === undefined || d <= to);
}

function compileAssignee(
  assignee: ViewFilter['assignee'],
): ((assigneeId: string | null) => boolean) | null {
  if (assignee === undefined) return null;
  if (assignee === 'none') return (id) => id === null;
  if (assignee === 'any') return (id) => id !== null;
  const ids = new Set(assignee);
  return (id) => id !== null && ids.has(id);
}

function matchesItem(filter: CompiledFilter, item: Item): boolean {
  return (
    (filter.status === null || filter.status.has(item.status)) &&
    (filter.date === null || filter.date(item.date)) &&
    (filter.assignee === null || filter.assignee(item.assignee_id)) &&
    (filter.text === null || filter.text([item.title, item.body]))
  );
}

/** Trash areas and people: no status, no date, no assignee. */
function matchesOther(filter: CompiledFilter, texts: string[]): boolean {
  return (
    filter.status === null &&
    (filter.date === null || filter.date(null)) &&
    (filter.assignee === null || filter.assignee(null)) &&
    (filter.text === null || filter.text(texts))
  );
}
