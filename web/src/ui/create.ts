// Where rows created from a view land and what they start with, so a new row shows up in the view
// it was added from (contract §9 filters). Pure.
import type { ItemCreateArgs } from '../actions/index.ts';
import type { Kind } from '../contract.ts';
import type { Placement } from '../model/tree.ts';
import { isValidDay, resolveDateExpr, type ViewDef } from '../views/index.ts';

/**
 * The placement for rows added to a view as a whole (its inline add, `n`): the area, the item
 * (as children), or Inbox for every other scope. Null for Trash, which takes no new rows.
 */
export function viewPlacement(def: ViewDef): Placement | null {
  switch (def.scope.type) {
    case 'area':
      return { parent_id: null, area_id: def.scope.id };
    case 'item':
      return { parent_id: def.scope.id, area_id: null };
    case 'trash':
      return null;
    case 'all':
    case 'inbox':
    case 'person':
      return { parent_id: null, area_id: null };
  }
}

/** Column values a new item takes so that the view's filter keeps showing it. */
export type CreationDefaults = Pick<ItemCreateArgs, 'status' | 'date' | 'assignee_id'>;

/**
 * Defaults derived from the view: `backlog` when the status filter wants backlog but not open; a
 * date when the date filter requires one (today, clamped into the range); the person of a person
 * scope, else the first person an assignee filter lists. Keys the view does not constrain stay out,
 * so the server defaults apply.
 */
export function creationDefaults(def: ViewDef, today: string): CreationDefaults {
  const out: CreationDefaults = {};
  const { filter } = def;
  if (filter.status && !filter.status.includes('open') && filter.status.includes('backlog')) {
    out.status = 'backlog';
  }
  if (filter.date === 'any') {
    out.date = today;
  } else if (typeof filter.date === 'object' && filter.date !== null) {
    const from = resolve(filter.date.from, today);
    const to = resolve(filter.date.to, today);
    let day = today;
    if (from !== null && day < from) day = from;
    if (to !== null && day > to) day = to;
    if (from === null || to === null || from <= to) out.date = day;
  }
  if (def.scope.type === 'person') {
    out.assignee_id = def.scope.id;
  } else if (Array.isArray(filter.assignee) && filter.assignee[0] !== undefined) {
    out.assignee_id = filter.assignee[0];
  }
  return out;
}

function resolve(expr: string | undefined, today: string): string | null {
  if (expr === undefined) return null;
  try {
    const day = resolveDateExpr(expr, today);
    return day !== null && isValidDay(day) ? day : null;
  } catch {
    return null;
  }
}

/**
 * The kind a view's plain "add" creates: a project when the kind filter admits projects only and
 * the placement is a root (projects are always roots), else a task.
 */
export function defaultKind(def: ViewDef, placement: Placement): Kind {
  const kinds = def.filter.kind;
  if (
    placement.parent_id === null &&
    kinds &&
    kinds.includes('project') &&
    !kinds.includes('task')
  ) {
    return 'project';
  }
  return 'task';
}
