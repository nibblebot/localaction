// Area and person pickers and the done toggle over any view definition (contract §9): read which
// area and person a def narrows to and whether it shows done items, and swap any of them while
// keeping every other filter key, `group_by`, and `sort`. Person + Area is scope `area` plus
// `filter.assignee`. Pure: no Solid, no DOM.
import type { Status, ViewFilter, ViewScope } from '../contract.ts';
import type { ViewDef } from './types.ts';

/** `any`: every area (scope `all`); `inbox`: Inbox; `area:<id>`: that area. */
export type AreaChoice = 'any' | 'inbox' | `area:${string}`;

/**
 * `any`: no assignee filter; `none`: unassigned; `assigned`: anyone assigned; `person:<id>`: that
 * person; `several`: a list of other than one person, which the picker shows but does not offer.
 */
export type PersonChoice = 'any' | 'none' | 'assigned' | `person:${string}` | 'several';

/** The area a def narrows to; null for `item` and `trash` scopes. A person scope is `any`. */
export function areaChoice(def: ViewDef): AreaChoice | null {
  switch (def.scope.type) {
    case 'all':
    case 'person':
      return 'any';
    case 'inbox':
      return 'inbox';
    case 'area':
      return `area:${def.scope.id}`;
    case 'item':
    case 'trash':
      return null;
  }
}

/**
 * The person a def narrows to; null for `trash`. A person scope or a one-person assignee list is
 * `person:<id>`; a list of any other length is `several`.
 */
export function personChoice(def: ViewDef): PersonChoice | null {
  if (def.scope.type === 'trash') return null;
  if (def.scope.type === 'person') return `person:${def.scope.id}`;
  const { assignee } = def.filter;
  if (assignee === undefined) return 'any';
  if (assignee === 'none') return 'none';
  if (assignee === 'any') return 'assigned';
  const ids = new Set(assignee);
  const [only] = ids;
  return ids.size === 1 && only !== undefined ? `person:${only}` : 'several';
}

/** The status filter lists `done` and nothing else, as the Logbook's does. */
export function onlyDone(def: ViewDef): boolean {
  const { status } = def.filter;
  return status !== undefined && status.length > 0 && status.every((s) => s === 'done');
}

/**
 * Whether a def shows done items: `shown` when its status filter allows `done` (no `status` key
 * allows every status), `hidden` when it leaves done out. Null where the toggle does not apply:
 * Trash, and a filter of `done` alone ({@link onlyDone}), which hiding would leave empty.
 */
export function doneChoice(def: ViewDef): 'shown' | 'hidden' | null {
  if (def.scope.type === 'trash' || onlyDone(def)) return null;
  const { status } = def.filter;
  return status === undefined || status.includes('done') ? 'shown' : 'hidden';
}

const STATUS_ORDER: readonly Status[] = ['open', 'backlog', 'done'];

/**
 * `def` with done items shown or hidden, keeping every other key. Showing adds `done` to the status
 * filter (a def without one already shows everything); hiding takes it out, and a def without a
 * status filter gets `open, backlog`. Statuses keep the order open, backlog, done.
 */
export function withDone(def: ViewDef, show: boolean): ViewDef {
  const filter: ViewFilter = { ...def.filter };
  if (!show || filter.status !== undefined) {
    const allowed = new Set<Status>(filter.status ?? STATUS_ORDER);
    if (show) allowed.add('done');
    else allowed.delete('done');
    filter.status = STATUS_ORDER.filter((s) => allowed.has(s));
  }
  return { scope: def.scope, filter, group_by: def.group_by, sort: def.sort };
}

/**
 * `def` with its scope set to `all`, `inbox`, or the area. A person scope first moves into
 * `filter.assignee` as `[id]`, so the person stays.
 */
export function withArea(def: ViewDef, choice: AreaChoice): ViewDef {
  const filter: ViewFilter =
    def.scope.type === 'person' ? { ...def.filter, assignee: [def.scope.id] } : { ...def.filter };
  let scope: ViewScope;
  if (choice === 'any') scope = { type: 'all' };
  else if (choice === 'inbox') scope = { type: 'inbox' };
  else scope = { type: 'area', id: choice.slice('area:'.length) };
  return { scope, filter, group_by: def.group_by, sort: def.sort };
}

/**
 * `def` with `filter.assignee` set for the choice (`any` removes the key). A person scope first
 * becomes `all`.
 */
export function withPerson(def: ViewDef, choice: Exclude<PersonChoice, 'several'>): ViewDef {
  const scope: ViewScope = def.scope.type === 'person' ? { type: 'all' } : def.scope;
  const filter: ViewFilter = { ...def.filter };
  delete filter.assignee;
  if (choice === 'none') filter.assignee = 'none';
  else if (choice === 'assigned') filter.assignee = 'any';
  else if (choice !== 'any') filter.assignee = [choice.slice('person:'.length)];
  return { scope, filter, group_by: def.group_by, sort: def.sort };
}
