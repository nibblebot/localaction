// Unsaved focus views (contract §9): what opening an area, task, or person shows until the user
// saves it as a `views` row. Done items stay out unless the task itself is done.
import { ancestors, type Tables } from '../model/tree.ts';
import type { ViewDef } from './types.ts';

/** Opening an area: its open and backlog items, grouped by status, in outline order. */
export function areaFocusView(areaId: string): ViewDef {
  return {
    scope: { type: 'area', id: areaId },
    filter: { status: ['open', 'backlog'] },
    group_by: 'status',
    sort: 'position',
  };
}

/**
 * Opening a task: its open and backlog descendants (the item is the header), grouped by status.
 * When the task or one of its ancestors is done, every descendant: status hiding would otherwise
 * leave the view empty.
 */
export function itemFocusView(itemId: string, tables: Pick<Tables, 'items'>): ViewDef {
  const item = tables.items[itemId];
  const done =
    item !== undefined &&
    (item.status === 'done' || ancestors(tables.items, item).some((a) => a.status === 'done'));
  return {
    scope: { type: 'item', id: itemId },
    filter: done ? {} : { status: ['open', 'backlog'] },
    group_by: 'status',
    sort: 'position',
  };
}

/** Opening a person: their open and backlog items, grouped by area, by date. */
export function personFocusView(personId: string): ViewDef {
  return {
    scope: { type: 'person', id: personId },
    filter: { status: ['open', 'backlog'] },
    group_by: 'area',
    sort: 'date',
  };
}
