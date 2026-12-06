// View sort order (contract §9): one key, optional `-` for descending, nulls last in either
// direction, ties by `(position, id)`.
import type { Sort, SortKey } from '../contract.ts';
import { comparePosition } from '../model/tree.ts';
import type { EntityRow, OutlineNode } from './types.ts';

/** Splits a view `sort` into its key and direction: `-date` → `{ key: 'date', descending: true }`. */
export function parseSort(sort: Sort): { key: SortKey; descending: boolean } {
  return sort.startsWith('-')
    ? { key: sort.slice(1) as SortKey, descending: true }
    : { key: sort as SortKey, descending: false };
}

const collator = new Intl.Collator('en', { numeric: true });

/**
 * Compares titles and names as people read them: alphabetical before letter case, digit runs by
 * value ("Task 2" before "Task 10"). Falls back to byte order, so distinct strings never tie.
 */
export function compareText(a: string, b: string): number {
  return collator.compare(a, b) || compareBytes(a, b);
}

function compareBytes(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function sortBy<T>(
  sort: Sort,
  field: (row: T, key: SortKey) => string | null,
  tie: (a: T, b: T) => number,
): (a: T, b: T) => number {
  const { key, descending } = parseSort(sort);
  const compare = key === 'title' ? compareText : compareBytes;
  return (a, b) => {
    const x = field(a, key);
    const y = field(b, key);
    if (x !== y) {
      if (x === null) return 1;
      if (y === null) return -1;
      const order = compare(x, y);
      if (order !== 0) return descending ? -order : order;
    }
    return tie(a, b);
  };
}

/** Orders outline rows (top-level rows in a group, or siblings) by `sort`. */
export function compareNodes(sort: Sort): (a: OutlineNode, b: OutlineNode) => number {
  return sortBy<OutlineNode>(
    sort,
    (node, key) => node.item[key],
    (a, b) => comparePosition(a.item, b.item),
  );
}

const TABLE_RANK = { areas: 0, items: 1, people: 2 } as const;

// Areas and people lack some sort columns: `title` reads their name; `date` and `completed_at` are
// null for both, and `position` is null for people.
function entityField(entry: EntityRow, key: SortKey): string | null {
  if (entry.table === 'items') return entry.row[key];
  switch (key) {
    case 'title':
      return entry.row.name;
    case 'position':
      return entry.table === 'areas' ? entry.row.position : null;
    case 'date':
    case 'completed_at':
      return null;
    default:
      return entry.row[key];
  }
}

/** Orders Trash rows by `sort`; ties by position (nulls last), then id, then table. */
export function compareEntities(sort: Sort): (a: EntityRow, b: EntityRow) => number {
  const byPosition = sortBy<EntityRow>('position', entityField, (a, b) => {
    if (a.row.id !== b.row.id) return a.row.id < b.row.id ? -1 : 1;
    return TABLE_RANK[a.table] - TABLE_RANK[b.table];
  });
  return sortBy(sort, entityField, byPosition);
}
