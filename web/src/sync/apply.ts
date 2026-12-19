// Optimistic apply (contract §3, §7): the client's mirror of the server's command semantics. Pure:
// tables in, tables out, unchanged tables and rows shared. A command the server would reject is
// skipped; outcomes of conflict rules that the local state decides are applied as the server
// would (a create under a trashed parent lands in Inbox, a move into a cycle is a no-op, …).
// Timestamps use the caller's clock; the server's row replaces the optimistic copy.
import { generateKeyBetween } from 'fractional-indexing';
import type { Area, Command, Item, Person, TableName, View } from '../contract.ts';
import {
  isAreaInTrash,
  isItemInTrash,
  isSelfOrDescendant,
  type Placement,
  type Tables,
} from '../model/tree.ts';
import { validateCommand } from './schema.ts';

/** The next fractional-index key strictly between `a` and `b` (null = open end), per §1. */
export function keyBetween(a: string | null, b: string | null): string {
  return generateKeyBetween(a, b);
}

/** Tables whose rows carry a sibling position. */
export type PositionedTable = 'areas' | 'items' | 'views';

/**
 * The key that appends a row after its siblings, as the server computes an omitted `position`:
 * after the greatest position among the siblings, deleted ones included. Items take the target
 * placement; areas take `placement.parent_id` as their parent area (null = the top level); views
 * are one flat list. `excludeId` leaves the moving row itself out.
 */
export function appendPosition(
  tables: Tables,
  table: PositionedTable,
  placement: Placement = { parent_id: null, area_id: null },
  excludeId?: string,
): string {
  let last: string | null = null;
  const consider = (row: { id: string; position: string }): void => {
    if (row.id !== excludeId && (last === null || row.position > last)) last = row.position;
  };
  if (table === 'items') {
    for (const item of Object.values(tables.items)) {
      const sibling =
        placement.parent_id !== null
          ? item.parent_id === placement.parent_id
          : item.parent_id === null && item.area_id === placement.area_id;
      if (sibling) consider(item);
    }
  } else if (table === 'areas') {
    for (const area of Object.values(tables.areas)) {
      if (area.parent_id === placement.parent_id) consider(area);
    }
  } else {
    for (const row of Object.values(tables[table])) consider(row);
  }
  return keyBetween(last, null);
}

/** Row ids written by a replay, per table. */
export type Touched = { [T in TableName]: Set<string> };

/** Copy-on-write working state: a table map is copied on its first write, rows are replaced. */
export class Draft {
  readonly tables: Tables;
  readonly touched: Touched = {
    areas: new Set(),
    items: new Set(),
    people: new Set(),
    views: new Set(),
    conflicts: new Set(),
  };
  private readonly copied = new Set<TableName>();

  constructor(base: Tables) {
    this.tables = { ...base };
  }

  write<T extends TableName>(table: T, row: Tables[T][string]): void {
    const tables = this.tables as unknown as Record<TableName, Record<string, unknown>>;
    let rows: Record<string, unknown> = tables[table];
    if (!this.copied.has(table)) {
      rows = { ...rows };
      tables[table] = rows;
      this.copied.add(table);
    }
    rows[row.id] = row;
    this.touched[table].add(row.id);
  }
}

/** Applies one command to the draft in place. `now` stamps created_at/updated_at/deleted_at. */
export function applyToDraft(draft: Draft, command: Command, now: string): void {
  if (validateCommand(command) !== null) return;
  const t = draft.tables;
  switch (command.op) {
    case 'put':
      if (t[command.table][command.id] === undefined) putRow(draft, command, now);
      return;
    case 'patch':
      patchRow(draft, command, now);
      return;
    case 'move':
      moveRow(draft, command, now);
      return;
    case 'delete': {
      const row = t[command.table][command.id];
      if (row && row.deleted_at === null) {
        draft.write(command.table, { ...row, deleted_at: now, updated_at: now });
      }
      return;
    }
    case 'restore':
      restoreRow(draft, command.table, command.id, now);
      return;
  }
}

/**
 * Pure optimistic apply of one command: returns the tables after it, sharing every table and row
 * it did not write. A command the server would hard-reject, or that resolves to a no-op on this
 * state (missing row, existing id, blocked move), returns the input unchanged in content.
 */
export function applyCommand(tables: Tables, command: Command, now: string): Tables {
  const draft = new Draft(tables);
  applyToDraft(draft, command, now);
  return draft.tables;
}

/** Re-applies queued commands in order on top of `base` (§5 "Optimistic apply"). */
export function replay(
  base: Tables,
  commands: Iterable<{ command: Command; issued_at: string }>,
): Draft {
  const draft = new Draft(base);
  for (const { command, issued_at } of commands) applyToDraft(draft, command, issued_at);
  return draft;
}

function str(values: Record<string, unknown>, key: string, fallback: string): string {
  return key in values ? (values[key] as string) : fallback;
}

function strOrNull(values: Record<string, unknown>, key: string): string | null {
  return (values[key] as string | null | undefined) ?? null;
}

/** assignee_unavailable: an assignee that is missing or in Trash is dropped. */
function availableAssignee(tables: Tables, id: string | null): string | null {
  if (id === null) return null;
  const person: Person | undefined = tables.people[id];
  return person && person.deleted_at === null ? id : null;
}

function putRow(draft: Draft, command: Command & { op: 'put' }, now: string): void {
  const t = draft.tables;
  const v = command.values;
  const stamps = { id: command.id, created_at: now, updated_at: now, deleted_at: null };
  switch (command.table) {
    case 'areas': {
      // placement_missing / placement_trashed / area_too_deep: created as a top-level area.
      const wanted = strOrNull(v, 'parent_id');
      const parent = wanted === null ? undefined : t.areas[wanted];
      const parentId =
        parent && !isAreaInTrash(t.areas, parent) && parent.parent_id === null ? parent.id : null;
      const row: Area = {
        ...stamps,
        name: v.name as string,
        body: str(v, 'body', ''),
        position:
          str(v, 'position', '') ||
          appendPosition(t, 'areas', { parent_id: parentId, area_id: null }),
        color: strOrNull(v, 'color') as Area['color'],
        icon: strOrNull(v, 'icon') as Area['icon'],
        parent_id: parentId,
      };
      draft.write('areas', row);
      return;
    }
    case 'people':
      draft.write('people', { ...stamps, name: v.name as string, avatar: strOrNull(v, 'avatar') });
      return;
    case 'views': {
      const row: View = {
        ...stamps,
        name: v.name as string,
        position: str(v, 'position', '') || appendPosition(t, 'views'),
        scope: v.scope as View['scope'],
        filter: (v.filter ?? {}) as View['filter'],
        group_by: str(v, 'group_by', 'none') as View['group_by'],
        sort: str(v, 'sort', 'position') as View['sort'],
      };
      draft.write('views', row);
      return;
    }
    case 'items': {
      // placement_trashed / placement_missing: created in Inbox as a root.
      let placement: Placement = {
        parent_id: strOrNull(v, 'parent_id'),
        area_id: strOrNull(v, 'area_id'),
      };
      if (placement.parent_id !== null) {
        const parent = t.items[placement.parent_id];
        if (!parent || isItemInTrash(t, parent)) placement = { parent_id: null, area_id: null };
      } else if (placement.area_id !== null) {
        const area = t.areas[placement.area_id];
        if (!area || isAreaInTrash(t.areas, area)) placement = { parent_id: null, area_id: null };
      }
      const status = str(v, 'status', 'open') as Item['status'];
      const row: Item = {
        ...stamps,
        title: v.title as string,
        body: str(v, 'body', ''),
        position: str(v, 'position', '') || appendPosition(t, 'items', placement),
        area_id: placement.area_id,
        parent_id: placement.parent_id,
        status,
        completed_at: status === 'done' ? now : null,
        date: strOrNull(v, 'date'),
        assignee_id: availableAssignee(t, strOrNull(v, 'assignee_id')),
      };
      draft.write('items', row);
      return;
    }
    case 'conflicts':
      return;
  }
}

function patchRow(draft: Draft, command: Command & { op: 'patch' }, now: string): void {
  const t = draft.tables;
  if (command.table === 'items') {
    const row = t.items[command.id];
    if (!row) return;
    const values = { ...command.values };
    if ('assignee_id' in values) {
      const id = values.assignee_id as string | null;
      if (id !== null && availableAssignee(t, id) === null) delete values.assignee_id;
    }
    if (Object.keys(values).length === 0) return; // every column dropped: nothing is written
    const next = { ...row, ...values, updated_at: now } as Item;
    if ('status' in values) {
      next.completed_at =
        next.status !== 'done' ? null : row.status === 'done' ? row.completed_at : now;
    }
    draft.write('items', next);
    return;
  }
  const row = t[command.table][command.id];
  if (!row || Object.keys(command.values).length === 0) return;
  draft.write(command.table, { ...row, ...command.values, updated_at: now } as typeof row);
}

function moveRow(draft: Draft, command: Command & { op: 'move' }, now: string): void {
  const t = draft.tables;
  if (command.table === 'areas') {
    moveArea(draft, command, now);
    return;
  }
  if (command.table === 'views') {
    const row = t.views[command.id];
    if (row) draft.write('views', { ...row, position: command.position!, updated_at: now });
    return;
  }
  const row = t.items[command.id];
  if (!row) return;
  const target: Placement = {
    parent_id: command.parent_id ?? null,
    area_id: command.area_id ?? null,
  };
  if (target.parent_id !== null) {
    const parent = t.items[target.parent_id];
    if (!parent) return; // move_target_missing
    if (isItemInTrash(t, parent)) return; // move_target_trashed
    if (isSelfOrDescendant(t.items, target.parent_id, row.id)) return; // move_cycle
  } else if (target.area_id !== null) {
    const area = t.areas[target.area_id];
    if (!area || isAreaInTrash(t.areas, area)) return; // move_target_missing / move_target_trashed
  }
  const position = command.position ?? appendPosition(t, 'items', target, row.id);
  draft.write('items', { ...row, ...target, position, updated_at: now });
}

/**
 * An area move: `parent_id` absent keeps the parent, null makes it top-level (always applies), an
 * id nests it, unless the parent is missing (move_target_missing), is itself a sub-area or the
 * area has live sub-areas (area_too_deep), or the parent is in Trash (move_target_trashed): then
 * the move is a no-op.
 */
function moveArea(draft: Draft, command: Command & { op: 'move' }, now: string): void {
  const t = draft.tables;
  const row = t.areas[command.id];
  if (!row) return;
  let parentId = row.parent_id;
  if ('parent_id' in command) {
    parentId = command.parent_id ?? null;
    if (parentId !== null) {
      const parent = t.areas[parentId];
      if (!parent) return; // move_target_missing
      const hasSubAreas = Object.values(t.areas).some(
        (a) => a.parent_id === row.id && a.deleted_at === null,
      );
      if (parent.parent_id !== null || hasSubAreas) return; // area_too_deep
      if (isAreaInTrash(t.areas, parent)) return; // move_target_trashed
    }
  }
  draft.write('areas', {
    ...row,
    parent_id: parentId,
    position: command.position!,
    updated_at: now,
  });
}

function restoreRow(draft: Draft, table: TableName, id: string, now: string): void {
  const t = draft.tables;
  if (table === 'areas') {
    const row = t.areas[id];
    if (!row || row.deleted_at === null) return;
    const next: Area = { ...row, deleted_at: null, updated_at: now };
    // restore_to_top_level: the parent is in Trash or is itself a sub-area now; appended last.
    const parent = row.parent_id === null ? undefined : t.areas[row.parent_id];
    if (parent && (isAreaInTrash(t.areas, parent) || parent.parent_id !== null)) {
      next.parent_id = null;
      next.position = appendPosition(t, 'areas', { parent_id: null, area_id: null }, id);
    }
    draft.write('areas', next);
    return;
  }
  if (table !== 'items') {
    const row = t[table][id];
    if (row && row.deleted_at !== null) {
      draft.write(table, { ...row, deleted_at: null, updated_at: now } as typeof row);
    }
    return;
  }
  const row = t.items[id];
  if (!row || row.deleted_at === null) return;
  const next: Item = { ...row, deleted_at: null, updated_at: now };
  // restore_to_inbox: the parent or the root's area is still in Trash; appended to the Inbox.
  const parent = row.parent_id === null ? undefined : t.items[row.parent_id];
  const area = row.area_id === null ? undefined : t.areas[row.area_id];
  if ((parent && isItemInTrash(t, parent)) || (area && isAreaInTrash(t.areas, area))) {
    next.parent_id = null;
    next.area_id = null;
    next.position = appendPosition(t, 'items', { parent_id: null, area_id: null }, id);
  }
  draft.write('items', next);
}
