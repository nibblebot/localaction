// Shape validation of user-edited view definitions (contract §3 value rules, §9 format), run by the
// view editor before it sends a `views` command. State-independent, like the server's hard rejects:
// a scope id is checked for format, not existence.
import type { GroupBy, Kind, Sort, SortKey, Status, ViewFilter, ViewScope } from '../contract.ts';
import { isDateExpr } from './dates.ts';
import type { ViewDef } from './types.ts';

/**
 * - `missing_value`: a required value is absent (`scope`, `scope.type`, `scope.id`).
 * - `bad_value`: wrong type, or outside its enum or format.
 * - `bad_id`: an id that does not match `^[A-Za-z0-9_-]{1,64}$`.
 * - `unknown_key`: a key the format does not define (in `scope`, `filter`, or a date range).
 */
export type ViewDefErrorCode = 'missing_value' | 'bad_value' | 'bad_id' | 'unknown_key';

/** One problem in a view definition. */
export interface ViewDefError {
  /** Where: `scope`, `scope.id`, `filter.status[1]`, `filter.date.from`, …; `''` = the whole value. */
  path: string;
  code: ViewDefErrorCode;
  /** English explanation for the editor. */
  message: string;
}

/** Result of {@link validateViewDef}. */
export type ViewDefValidation = { ok: true; def: ViewDef } | { ok: false; errors: ViewDefError[] };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SCOPE_NEEDS_ID: Record<ViewScope['type'], boolean> = {
  all: false,
  inbox: false,
  area: true,
  item: true,
  person: true,
  trash: false,
};
const STATUSES: Record<Status, true> = { open: true, backlog: true, done: true };
const KINDS: Record<Kind, true> = { project: true, task: true };
const GROUP_BYS: Record<GroupBy, true> = {
  none: true,
  status: true,
  area: true,
  date: true,
  assignee: true,
  kind: true,
};
const SORT_KEYS: Record<SortKey, true> = {
  position: true,
  date: true,
  title: true,
  created_at: true,
  updated_at: true,
  completed_at: true,
  deleted_at: true,
};
const DATE_EXPR_HELP = 'YYYY-MM-DD, today, today+N, today-N, week_start, or week_end';

type Report = (path: string, code: ViewDefErrorCode, message: string) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMember<K extends string>(table: Record<K, unknown>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

/**
 * Validates a view definition's `scope`, `filter`, `group_by`, and `sort` (other keys, such as a
 * row's `name`, are ignored). Absent `filter`, `group_by`, and `sort` take the column defaults `{}`,
 * `none`, and `position`, as in a `put`. Collects every error rather than stopping at the first;
 * on success returns a normalised copy holding only those four keys.
 */
export function validateViewDef(input: unknown): ViewDefValidation {
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [{ path: '', code: 'bad_value', message: 'A view definition must be an object.' }],
    };
  }
  const errors: ViewDefError[] = [];
  const report: Report = (path, code, message) => errors.push({ path, code, message });

  const scope = checkScope(input.scope, report);
  const filter = input.filter === undefined ? {} : checkFilter(input.filter, report);
  let groupBy: GroupBy | null = 'none';
  if (input.group_by !== undefined) {
    groupBy = isMember(GROUP_BYS, input.group_by) ? input.group_by : null;
    if (groupBy === null) {
      report('group_by', 'bad_value', `Group by one of: ${Object.keys(GROUP_BYS).join(', ')}.`);
    }
  }
  let sort: Sort | null = 'position';
  if (input.sort !== undefined) {
    const key = typeof input.sort === 'string' ? input.sort.replace(/^-/, '') : null;
    sort = isMember(SORT_KEYS, key) ? (input.sort as Sort) : null;
    if (sort === null) {
      const keys = Object.keys(SORT_KEYS).join(', ');
      report(
        'sort',
        'bad_value',
        `Sort by one of: ${keys}, optionally prefixed with - to reverse.`,
      );
    }
  }

  if (errors.length > 0 || scope === null || filter === null || groupBy === null || sort === null) {
    return { ok: false, errors };
  }
  return { ok: true, def: { scope, filter, group_by: groupBy, sort } };
}

function checkScope(value: unknown, report: Report): ViewScope | null {
  if (value === undefined) {
    report('scope', 'missing_value', 'A view needs a scope.');
    return null;
  }
  if (!isRecord(value)) {
    report('scope', 'bad_value', 'The scope must be an object with a type.');
    return null;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'type' && key !== 'id') report(`scope.${key}`, 'unknown_key', 'Not a scope key.');
  }
  const { type, id } = value;
  if (type === undefined) {
    report('scope.type', 'missing_value', 'The scope needs a type.');
    return null;
  }
  if (!isMember(SCOPE_NEEDS_ID, type)) {
    const types = Object.keys(SCOPE_NEEDS_ID).join(', ');
    report('scope.type', 'bad_value', `The scope type must be one of: ${types}.`);
    return null;
  }
  switch (type) {
    case 'all':
    case 'inbox':
    case 'trash':
      if (id !== undefined) report('scope.id', 'unknown_key', `A ${type} scope takes no id.`);
      return { type };
    case 'area':
    case 'item':
    case 'person':
      if (id === undefined) {
        report('scope.id', 'missing_value', `A ${type} scope needs the id of its ${type}.`);
        return null;
      }
      if (typeof id !== 'string' || !ID_RE.test(id)) {
        report('scope.id', 'bad_id', 'Ids are 1–64 letters, digits, - or _.');
        return null;
      }
      return { type, id };
  }
}

function checkFilter(value: unknown, report: Report): ViewFilter | null {
  if (!isRecord(value)) {
    report('filter', 'bad_value', 'The filter must be an object.');
    return null;
  }
  const filter: ViewFilter = {};
  for (const [key, entry] of Object.entries(value)) {
    const path = `filter.${key}`;
    switch (key) {
      case 'status': {
        const list = checkList(entry, path, STATUSES, report);
        if (list) filter.status = list;
        break;
      }
      case 'kind': {
        const list = checkList(entry, path, KINDS, report);
        if (list) filter.kind = list;
        break;
      }
      case 'date': {
        const date = checkDate(entry, report);
        if (date) filter.date = date;
        break;
      }
      case 'assignee': {
        const assignee = checkAssignee(entry, report);
        if (assignee) filter.assignee = assignee;
        break;
      }
      case 'text':
        if (typeof entry === 'string') filter.text = entry;
        else report(path, 'bad_value', 'The text filter must be a string.');
        break;
      default:
        report(path, 'unknown_key', 'Filter keys are status, kind, date, assignee, and text.');
    }
  }
  return filter;
}

function checkList<K extends string>(
  value: unknown,
  path: string,
  allowed: Record<K, true>,
  report: Report,
): K[] | null {
  const help = `one of: ${Object.keys(allowed).join(', ')}`;
  if (!Array.isArray(value)) {
    report(path, 'bad_value', `Expected a list of ${help}.`);
    return null;
  }
  const list: K[] = [];
  value.forEach((entry: unknown, index) => {
    if (isMember(allowed, entry)) list.push(entry);
    else report(`${path}[${index}]`, 'bad_value', `Expected ${help}.`);
  });
  return list.length === value.length ? list : null;
}

function checkDate(value: unknown, report: Report): ViewFilter['date'] | null {
  if (value === 'none' || value === 'any') return value;
  if (!isRecord(value)) {
    report('filter.date', 'bad_value', 'The date filter is "none", "any", or {from, to}.');
    return null;
  }
  const range: { from?: string; to?: string } = {};
  let ok = true;
  for (const [bound, expr] of Object.entries(value)) {
    const path = `filter.date.${bound}`;
    if (bound !== 'from' && bound !== 'to') {
      report(path, 'unknown_key', 'A date range has only from and to.');
      ok = false;
    } else if (typeof expr !== 'string' || !isDateExpr(expr)) {
      report(path, 'bad_value', `Expected ${DATE_EXPR_HELP}.`);
      ok = false;
    } else {
      range[bound] = expr;
    }
  }
  return ok ? range : null;
}

function checkAssignee(value: unknown, report: Report): ViewFilter['assignee'] | null {
  if (value === 'none' || value === 'any') return value;
  if (!Array.isArray(value)) {
    report('filter.assignee', 'bad_value', 'The assignee filter is "none", "any", or person ids.');
    return null;
  }
  const ids: string[] = [];
  value.forEach((entry: unknown, index) => {
    if (typeof entry === 'string' && ID_RE.test(entry)) ids.push(entry);
    else report(`filter.assignee[${index}]`, 'bad_id', 'Ids are 1–64 letters, digits, - or _.');
  });
  return ids.length === value.length ? ids : null;
}
