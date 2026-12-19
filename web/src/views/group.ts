// `group_by` partitions of top-level rows (contract §9), in the stated group order.
import type { GroupBy, Item } from '../contract.ts';
import { areaOutline, areaPath, effectiveAreaId, type Tables } from '../model/tree.ts';
import { addDays, isoWeekday, WEEKDAY_NAMES } from './dates.ts';
import { compareText } from './sort.ts';
import type { ViewGroup } from './types.ts';

interface GroupSpec {
  key: string;
  label: string | null;
}

/** Group order for a `group_by` plus the key of each top-level item. */
export interface Grouping {
  specs: GroupSpec[];
  keyOf: (item: Item) => string;
}

/** The groups of `groupBy` in contract order; `today` places the date buckets. */
export function grouping(groupBy: GroupBy, tables: Tables, today: string): Grouping {
  switch (groupBy) {
    case 'none':
      return { specs: [{ key: 'all', label: null }], keyOf: () => 'all' };
    case 'status':
      return {
        specs: [
          { key: 'open', label: 'Open' },
          { key: 'backlog', label: 'Backlog' },
          { key: 'done', label: 'Done' },
        ],
        keyOf: (item) => item.status,
      };
    case 'area': {
      // Outline order; a sub-area's label names its parent: "Parent › Sub".
      return {
        specs: [
          { key: 'inbox', label: 'Inbox' },
          ...areaOutline(tables.areas).map((area) => ({
            key: `area:${area.id}`,
            label: areaPath(tables.areas, area)
              .map((a) => a.name)
              .join(' › '),
          })),
        ],
        keyOf: (item) => {
          const areaId = effectiveAreaId(tables.items, item);
          return areaId === null ? 'inbox' : `area:${areaId}`;
        },
      };
    }
    case 'assignee': {
      const people = Object.values(tables.people).sort(
        (a, b) => compareText(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
      return {
        specs: [
          { key: 'unassigned', label: 'Unassigned' },
          ...people.map((person) => ({ key: `person:${person.id}`, label: person.name })),
        ],
        keyOf: (item) => (item.assignee_id === null ? 'unassigned' : `person:${item.assignee_id}`),
      };
    }
    case 'date':
      return dateGrouping(today);
  }
}

/** Overdue, Today, Tomorrow, one group per day through `today+6` by weekday, Later, No date. */
function dateGrouping(today: string): Grouping {
  const tomorrow = addDays(today, 1);
  const lastDay = addDays(today, 6);
  const weekdays: GroupSpec[] = [];
  for (let day = addDays(today, 2); day <= lastDay; day = addDays(day, 1)) {
    weekdays.push({ key: day, label: WEEKDAY_NAMES[isoWeekday(day)] ?? day });
  }
  return {
    specs: [
      { key: 'overdue', label: 'Overdue' },
      { key: 'today', label: 'Today' },
      { key: 'tomorrow', label: 'Tomorrow' },
      ...weekdays,
      { key: 'later', label: 'Later' },
      { key: 'none', label: 'No date' },
    ],
    keyOf: ({ date }) => {
      if (date === null) return 'none';
      if (date < today) return 'overdue';
      if (date === today) return 'today';
      if (date === tomorrow) return 'tomorrow';
      return date <= lastDay ? date : 'later';
    },
  };
}

/**
 * Buckets `rows` into the non-empty groups of `specs`, in spec order, each sorted by `compare`.
 * Keys without a spec (a reference to an area or person missing from the tables) follow, ordered
 * by key and labelled with the referenced id.
 */
export function partition<R>(
  rows: readonly R[],
  specs: readonly GroupSpec[],
  keyOf: (row: R) => string,
  compare: (a: R, b: R) => number,
): ViewGroup<R>[] {
  const buckets = new Map<string, R[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  const groups: ViewGroup<R>[] = [];
  for (const spec of specs) {
    const bucket = buckets.get(spec.key);
    if (!bucket) continue;
    groups.push({ key: spec.key, label: spec.label, rows: bucket.sort(compare) });
    buckets.delete(spec.key);
  }
  const dangling = [...buckets].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [key, bucket] of dangling) {
    groups.push({ key, label: key.slice(key.indexOf(':') + 1), rows: bucket.sort(compare) });
  }
  return groups;
}
