// Where rows created from a view land and what they start with, so a new row shows up in the view
// it was added from (contract §9 filters), and how typed codes (`+area @person !date`) change that.
// Pure.
import type { ItemCreateArgs } from '../actions/index.ts';
import type { Placement } from '../model/tree.ts';
import { isValidDay, onlyDone, resolveDateExpr, type ViewDef } from '../views/index.ts';
import type { QuickAddParse } from './quickadd.ts';

/**
 * The placement for rows added to a view as a whole (its inline add, `n`): the area, the item
 * (as children), or Inbox for every other scope. Null for Trash and for a view of done items alone
 * (the Logbook), which take no new rows: a new row starts open, so it would not show there.
 */
export function viewPlacement(def: ViewDef): Placement | null {
  if (onlyDone(def)) return null;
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

/** A quick add text whose codes resolved: the title plus the `+area`, `@person`, `!date` codes. */
export type QuickAddCodes = Extract<QuickAddParse, { ok: true }>;

/** One `task.create`, ready to perform. */
export interface CreateRequest {
  action: 'task.create';
  target: Placement;
  args: ItemCreateArgs;
}

const INBOX: Placement = { parent_id: null, area_id: null };

/**
 * Where and with what a typed add lands, given the focused view `def` (null: quick add, which adds
 * to Inbox). An area code (`+Home`, `+inbox`) puts the row at the root of that area or Inbox;
 * otherwise it goes where the view adds rows ({@link viewPlacement}), else Inbox. A view that takes
 * rows lends its {@link creationDefaults} even when an area code moved the row, so it still matches
 * the filters on screen; `@person` (or `@none`, which drops the assignee) and `!date` override
 * them.
 */
export function quickAddCreate(
  codes: QuickAddCodes,
  def: ViewDef | null,
  today: string,
): CreateRequest {
  const fromView = def ? viewPlacement(def) : null;
  const target: Placement =
    codes.area === undefined ? (fromView ?? INBOX) : { parent_id: null, area_id: codes.area };
  const args: ItemCreateArgs = {
    title: codes.title,
    ...(def && fromView ? creationDefaults(def, today) : {}),
  };
  if (codes.assignee === null) delete args.assignee_id;
  else if (codes.assignee !== undefined) args.assignee_id = codes.assignee;
  if (codes.date !== undefined) args.date = codes.date;
  return { action: 'task.create', target, args };
}
