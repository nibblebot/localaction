// Row builders and a text rendering of view results for the view-engine tests.
import type { Area, Item, Person } from '../../src/contract.ts';
import { emptyTables, type Tables } from '../../src/model/tree.ts';
import type { OutlineNode, ViewResult } from '../../src/views/index.ts';

const STAMP = '2026-12-01T09:00:00.000Z';

export function area(id: string, fields: Partial<Area> = {}): Area {
  return {
    id,
    name: id,
    body: '',
    position: 'a0',
    color: null,
    icon: null,
    parent_id: null,
    created_at: STAMP,
    updated_at: STAMP,
    deleted_at: null,
    ...fields,
  };
}

/** An item; `status: 'done'` also stamps `completed_at` unless given. */
export function item(id: string, fields: Partial<Item> = {}): Item {
  return {
    id,
    title: id,
    body: '',
    position: 'a0',
    area_id: null,
    parent_id: null,
    status: 'open',
    completed_at: fields.status === 'done' ? STAMP : null,
    date: null,
    assignee_id: null,
    created_at: STAMP,
    updated_at: STAMP,
    deleted_at: null,
    ...fields,
  };
}

export function person(id: string, fields: Partial<Person> = {}): Person {
  return {
    id,
    name: id,
    avatar: null,
    created_at: STAMP,
    updated_at: STAMP,
    deleted_at: null,
    ...fields,
  };
}

export function tables(rows: { areas?: Area[]; items?: Item[]; people?: Person[] }): Tables {
  const t = emptyTables();
  for (const row of rows.areas ?? []) t.areas[row.id] = row;
  for (const row of rows.items ?? []) t.items[row.id] = row;
  for (const row of rows.people ?? []) t.people[row.id] = row;
  return t;
}

/**
 * Renders a result as lines: `# Label` per group (`#` alone when unlabelled), then one line per row
 * — item ids indented two spaces per nesting level; Trash rows as `<table>:<id>`.
 */
export function lines(result: ViewResult): string[] {
  const out: string[] = [];
  const walk = (nodes: OutlineNode[], depth: number) => {
    for (const node of nodes) {
      out.push(`${'  '.repeat(depth)}${node.item.id}`);
      walk(node.children, depth + 1);
    }
  };
  if (result.type === 'trash') {
    for (const group of result.groups) {
      out.push(group.label === null ? '#' : `# ${group.label}`);
      for (const entry of group.rows) out.push(`${entry.table}:${entry.row.id}`);
    }
  } else {
    for (const group of result.groups) {
      out.push(group.label === null ? '#' : `# ${group.label}`);
      walk(group.rows, 0);
    }
  }
  return out;
}

/** The row lines of {@link lines} without headings or indentation. */
export function ids(result: ViewResult): string[] {
  return lines(result)
    .filter((line) => !line.startsWith('#'))
    .map((line) => line.trim());
}
