// The view editor's form model and the `views` commands it sends (contract §9; view editing is a
// client-side write outside the action registry, §10). Pure.
import { keyAt } from '../actions/index.ts';
import type { Command, GroupBy, Kind, SortKey, Status, View, ViewFilter } from '../contract.ts';
import { appendPosition } from '../sync/index.ts';
import { comparePosition, type Tables } from '../model/tree.ts';
import { parseSort, type ViewDef } from '../views/index.ts';

export type ScopeType = ViewDef['scope']['type'];
export type DateMode = 'off' | 'none' | 'any' | 'range';
export type AssigneeMode = 'off' | 'none' | 'any' | 'people';

/** Every field of the editor, as plain form values. */
export interface ViewForm {
  name: string;
  scopeType: ScopeType;
  /** The area, item, or person of those scopes; '' when not chosen. */
  scopeId: string;
  /** Statuses to show; none checked = every status (no `status` key). */
  status: Status[];
  /** Kinds to show; none checked = both (no `kind` key). */
  kind: Kind[];
  dateMode: DateMode;
  /** Date expressions (YYYY-MM-DD, today, today+N, …); '' = open bound. */
  dateFrom: string;
  dateTo: string;
  assigneeMode: AssigneeMode;
  assignees: string[];
  text: string;
  groupBy: GroupBy;
  sortKey: SortKey;
  sortDescending: boolean;
}

/** The form for a definition (a saved view, or a focus view being saved). */
export function formFromDef(name: string, def: ViewDef): ViewForm {
  const { filter } = def;
  const sort = parseSort(def.sort);
  const date = filter.date;
  const assignee = filter.assignee;
  return {
    name,
    scopeType: def.scope.type,
    scopeId: 'id' in def.scope ? def.scope.id : '',
    status: filter.status ? [...filter.status] : [],
    kind: filter.kind ? [...filter.kind] : [],
    dateMode: date === undefined ? 'off' : typeof date === 'string' ? date : 'range',
    dateFrom: typeof date === 'object' ? (date.from ?? '') : '',
    dateTo: typeof date === 'object' ? (date.to ?? '') : '',
    assigneeMode:
      assignee === undefined ? 'off' : typeof assignee === 'string' ? assignee : 'people',
    assignees: Array.isArray(assignee) ? [...assignee] : [],
    text: filter.text ?? '',
    groupBy: def.group_by,
    sortKey: sort.key,
    sortDescending: sort.descending,
  };
}

/** A blank form for "New view". */
export function blankForm(): ViewForm {
  return formFromDef('', {
    scope: { type: 'all' },
    filter: { status: ['open'] },
    group_by: 'area',
    sort: 'position',
  });
}

/**
 * The definition a form describes, unvalidated: hand it to `validateViewDef`, which reports
 * missing scope targets, bad date expressions, and the like by path.
 */
export function defFromForm(form: ViewForm): unknown {
  const filter: Record<string, unknown> = {};
  if (form.status.length > 0) filter.status = form.status;
  if (form.kind.length > 0) filter.kind = form.kind;
  if (form.dateMode === 'none' || form.dateMode === 'any') filter.date = form.dateMode;
  if (form.dateMode === 'range') {
    const range: Record<string, string> = {};
    if (form.dateFrom.trim() !== '') range.from = form.dateFrom.trim();
    if (form.dateTo.trim() !== '') range.to = form.dateTo.trim();
    filter.date = range;
  }
  if (form.assigneeMode === 'none' || form.assigneeMode === 'any') {
    filter.assignee = form.assigneeMode;
  }
  if (form.assigneeMode === 'people') filter.assignee = form.assignees;
  if (form.text.trim() !== '') filter.text = form.text.trim();
  const needsId =
    form.scopeType === 'area' || form.scopeType === 'item' || form.scopeType === 'person';
  const scope: Record<string, unknown> = { type: form.scopeType };
  if (needsId && form.scopeId !== '') scope.id = form.scopeId;
  return {
    scope,
    filter,
    group_by: form.groupBy,
    sort: form.sortDescending ? `-${form.sortKey}` : form.sortKey,
  };
}

/** `put views` for a new view, appended after the existing ones. */
export function createViewCommand(tables: Tables, id: string, name: string, def: ViewDef): Command {
  return {
    op: 'put',
    table: 'views',
    id,
    values: {
      name,
      scope: def.scope,
      filter: def.filter,
      group_by: def.group_by,
      sort: def.sort,
      position: appendPosition(tables, 'views'),
    },
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `patch views` of the fields that changed, or null when none did. */
export function patchViewCommand(view: View, name: string, def: ViewDef): Command | null {
  const values: Record<string, unknown> = {};
  if (view.name !== name) values.name = name;
  if (!sameJson(view.scope, def.scope)) values.scope = def.scope;
  if (!sameJson(normalizeFilter(view.filter), normalizeFilter(def.filter)))
    values.filter = def.filter;
  if (view.group_by !== def.group_by) values.group_by = def.group_by;
  if (view.sort !== def.sort) values.sort = def.sort;
  return Object.keys(values).length === 0
    ? null
    : { op: 'patch', table: 'views', id: view.id, values };
}

/** Key order does not make filters differ. */
function normalizeFilter(filter: ViewFilter): Record<string, unknown> {
  const entries = Object.entries(filter).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries);
}

/** Saved views that are not deleted, in navigation order. */
export function liveViews(tables: Tables): View[] {
  return Object.values(tables.views)
    .filter((v) => v.deleted_at === null)
    .sort(comparePosition);
}

/**
 * The `move views` commands that swap view `id` with its neighbour, re-keying neighbours when their
 * keys leave no gap. Null at the edge of the list.
 */
export function moveViewCommands(tables: Tables, id: string, to: 'up' | 'down'): Command[] | null {
  const ordered = liveViews(tables);
  const from = ordered.findIndex((v) => v.id === id);
  if (from < 0) return null;
  const others = ordered.filter((v) => v.id !== id);
  const index = to === 'up' ? from - 1 : from + 1;
  if (index < 0 || index > others.length) return null;
  const slot = keyAt(others, index);
  return [{ id, position: slot.position }, ...slot.respace].map((r): Command => ({
    op: 'move',
    table: 'views',
    id: r.id,
    position: r.position,
  }));
}
