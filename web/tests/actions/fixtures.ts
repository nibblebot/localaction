// Row builders, a sample world, and a minimal command applier for the action-layer tests.
import type { Area, Command, Item, Person } from '../../src/contract.ts';
import {
  comparePosition,
  emptyTables,
  siblings,
  type Placement,
  type Tables,
} from '../../src/model/tree.ts';

export const STAMP = '2026-12-06T09:30:00.000Z';

export function area(id: string, position: string, extra: Partial<Area> = {}): Area {
  const base = { id, name: id, body: '', position, color: null };
  return { ...base, created_at: STAMP, updated_at: STAMP, deleted_at: null, ...extra };
}

export function item(id: string, position: string, extra: Partial<Item> = {}): Item {
  return {
    id,
    kind: 'task',
    title: id,
    body: '',
    position,
    area_id: null,
    parent_id: null,
    status: 'open',
    completed_at: null,
    date: null,
    assignee_id: null,
    created_at: STAMP,
    updated_at: STAMP,
    deleted_at: null,
    ...extra,
  };
}

export function person(id: string, extra: Partial<Person> = {}): Person {
  return { id, name: id, created_at: STAMP, updated_at: STAMP, deleted_at: null, ...extra };
}

export function tablesOf(rows: { areas?: Area[]; items?: Item[]; people?: Person[] }): Tables {
  const tables = emptyTables();
  for (const a of rows.areas ?? []) tables.areas[a.id] = a;
  for (const i of rows.items ?? []) tables.items[i.id] = i;
  for (const p of rows.people ?? []) tables.people[p.id] = p;
  return tables;
}

/**
 * Areas home (a0), work (a1), deleted old (a2); people ann and deleted bob. Items:
 *
 * - Inbox: i1 (a0), i2 (a1, backlog, dated, assigned to ann)
 * - home: project p1 (a0) with children c1 (a0), deleted c2 (a1), c3 (a2) > g1 (a0); root task t1
 *   (a1, done)
 * - work: project p2 (a0)
 * - old: project p3 (a0) > x1, in Trash through the area
 */
export function world(): Tables {
  return tablesOf({
    areas: [
      area('home', 'a0', { color: 'blue' }),
      area('work', 'a1'),
      area('old', 'a2', { deleted_at: STAMP }),
    ],
    people: [person('ann'), person('bob', { deleted_at: STAMP })],
    items: [
      item('i1', 'a0'),
      item('i2', 'a1', { status: 'backlog', date: '2026-12-24', assignee_id: 'ann' }),
      item('p1', 'a0', { kind: 'project', area_id: 'home' }),
      item('t1', 'a1', { area_id: 'home', status: 'done', completed_at: STAMP }),
      item('c1', 'a0', { parent_id: 'p1' }),
      item('c2', 'a1', { parent_id: 'p1', deleted_at: STAMP }),
      item('c3', 'a2', { parent_id: 'p1' }),
      item('g1', 'a0', { parent_id: 'c3' }),
      item('p2', 'a0', { kind: 'project', area_id: 'work' }),
      item('p3', 'a0', { kind: 'project', area_id: 'old' }),
      item('x1', 'a0', { parent_id: 'p3' }),
    ],
  });
}

/**
 * Applies well-formed commands to a copy of `tables` the way the server writes them, for
 * asserting outcomes: no validation, no conflict rules, timestamps fixed to {@link STAMP}.
 */
export function apply(tables: Tables, commands: readonly Command[]): Tables {
  const out = structuredClone(tables);
  for (const c of commands) {
    const rows = out[c.table] as unknown as Record<string, Record<string, unknown>>;
    if (c.op === 'put') {
      const base =
        c.table === 'items' ? item(c.id, '') : c.table === 'areas' ? area(c.id, '') : person(c.id);
      rows[c.id] = { ...base, ...c.values };
      continue;
    }
    const row = rows[c.id];
    if (!row) throw new Error(`apply: no row ${c.table}/${c.id}`);
    if (c.op === 'patch') Object.assign(row, c.values);
    if (c.op === 'delete') row.deleted_at = STAMP;
    if (c.op === 'restore') row.deleted_at = null;
    if (c.op === 'move') {
      if (c.parent_id !== undefined) row.parent_id = c.parent_id;
      if (c.area_id !== undefined) row.area_id = c.area_id;
      if (c.position !== undefined) row.position = c.position;
    }
  }
  return out;
}

/** Ids of the non-deleted items in a placement, in (position, id) order. */
export function order(tables: Tables, placement: Placement): string[] {
  return siblings(tables.items, placement)
    .filter((i) => i.deleted_at === null)
    .map((i) => i.id);
}

/** Ids of the non-deleted areas in (position, id) order. */
export function areaOrder(tables: Tables): string[] {
  return Object.values(tables.areas)
    .filter((a) => a.deleted_at === null)
    .sort(comparePosition)
    .map((a) => a.id);
}

/** Deterministic id source: new1, new2, … */
export function ids(): () => string {
  let n = 0;
  return () => `new${++n}`;
}
