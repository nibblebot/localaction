// Unsaved focus views (contract §9): what opening an area, project, task, or person shows until the
// user saves it as a `views` row.
import type { ViewDef } from './types.ts';

/** Opening an area: its items, grouped by status, in outline order. */
export function areaFocusView(areaId: string): ViewDef {
  return { scope: { type: 'area', id: areaId }, filter: {}, group_by: 'status', sort: 'position' };
}

/** Opening a project or task: its descendants (the item is the header), grouped by status. */
export function itemFocusView(itemId: string): ViewDef {
  return { scope: { type: 'item', id: itemId }, filter: {}, group_by: 'status', sort: 'position' };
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
