// View queries: a view definition (contract §9) as one line of text, e.g.
// `+Home @Ann status:open !..today group:area sort:date milk`. Parsing compiles the codes of
// `model/codes.ts` plus `key:value` tokens to a `ViewDef`; formatting writes a def back in
// canonical order. Pure: no Solid, no DOM.
import type { GroupBy, SortKey, Status, ViewFilter, ViewScope } from '../contract.ts';
import {
  codeParts,
  type CodeError,
  formatDateFilter,
  formatRef,
  normalizeDateExpr,
  parseDateCode,
  parseRef,
  quote,
  type Ref,
  type RefKind,
  reservedWord,
  resolveRef,
  type Token,
  type TokenPart,
  tokenize,
} from '../model/codes.ts';
import type { Tables } from '../model/tree.ts';
import { parseSort } from './sort.ts';
import type { ViewDef } from './types.ts';
import { validateViewDef } from './validate.ts';

export type QueryParse = { ok: true; def: ViewDef } | { ok: false; errors: CodeError[] };

const STATUSES: readonly Status[] = ['open', 'backlog', 'done'];
const GROUPS: Record<string, GroupBy> = {
  none: 'none',
  status: 'status',
  area: 'area',
  date: 'date',
  person: 'assignee',
};
const SORTS: Record<string, SortKey> = {
  position: 'position',
  date: 'date',
  title: 'title',
  created: 'created_at',
  updated: 'updated_at',
  completed: 'completed_at',
  deleted: 'deleted_at',
};
const KEYS: readonly string[] = ['under', 'in', 'status', 'group', 'sort'];
const KEY_RE = /^(\p{L}[\p{L}\p{N}_]*):/u;

/** An unquoted `word:rest` token: the word as typed and the parts after the colon. */
function keyOf(token: Token): { word: string; value: TokenPart[] } | null {
  const [first, ...rest] = token.parts;
  if (token.sigil !== null || !first || first.quoted) return null;
  const match = KEY_RE.exec(first.text);
  if (!match) return null;
  const tail = first.text.slice(match[0].length);
  return { word: match[1] ?? '', value: tail ? [{ text: tail, quoted: false }, ...rest] : rest };
}

/**
 * Parses a query into a view definition.
 *
 * - Scope: at most one of `+Area`, `+inbox`, `under:<task>`, `in:trash`; none is `all`. Parsing
 *   never produces a `person` scope.
 * - `@Person` codes add to `filter.assignee` (in order, deduplicated); `@none` and `@any` stand
 *   alone.
 * - `status:a,b`, one `!date`, `group:<g>` (`person` = `assignee`), and `sort:[-]<k>`
 *   (`created` = `created_at`, …), each at most once. Keys and values are case-insensitive.
 * - Every other token is text, joined with single spaces into `filter.text`. An unquoted
 *   `word:rest` with an unknown `word` is an error; quoting makes it text.
 *
 * Refs in Trash resolve by `id:`. Errors come in input order. A successful result passes
 * `validateViewDef`.
 */
export function parseQuery(text: string, tables: Tables): QueryParse {
  const errors: CodeError[] = [];
  const fail = (token: Token, message: string) => {
    errors.push({ start: token.start, end: token.end, message });
  };
  const resolve = (token: Token, kind: RefKind, ref: Ref): string | null => {
    const resolved = resolveRef(ref, kind, tables, { allowTrashed: true });
    if (resolved.ok) return resolved.id;
    fail(token, resolved.message);
    return null;
  };

  let scope: ViewScope = { type: 'all' };
  let scopeToken: Token | null = null;
  /** Claims the scope for `token`; `next` is null when its ref did not resolve. */
  const setScope = (token: Token, next: ViewScope | null) => {
    if (scopeToken !== null) {
      fail(token, `“${token.raw}” is a second scope`);
      return;
    }
    scopeToken = token;
    if (next) scope = next;
  };

  const people: string[] = [];
  const special: { token: Token; value: 'none' | 'any' }[] = [];
  let date: ViewFilter['date'];
  let dateToken: Token | null = null;
  const usedKeys = new Set<string>();
  let status: Status[] | null = null;
  let groupBy: GroupBy = 'none';
  let sort: ViewDef['sort'] = 'position';
  const words: string[] = [];

  for (const token of tokenize(text)) {
    if (token.sigil === '+') {
      const ref = parseRef(codeParts(token));
      if (reservedWord('+', ref) === 'inbox') {
        setScope(token, { type: 'inbox' });
      } else {
        const id = resolve(token, 'area', ref);
        setScope(token, id === null ? null : { type: 'area', id });
      }
      continue;
    }
    if (token.sigil === '@') {
      const ref = parseRef(codeParts(token));
      const word = reservedWord('@', ref);
      if (word === 'none' || word === 'any') {
        special.push({ token, value: word });
      } else {
        const id = resolve(token, 'person', ref);
        if (id !== null && !people.includes(id)) people.push(id);
      }
      continue;
    }
    if (token.sigil === '!') {
      const code = parseDateCode(token.text.slice(1));
      if (dateToken !== null) {
        fail(token, `“${token.raw}” is a second date`);
      } else if (code === null) {
        fail(token, `“${token.raw}” is not a date`);
      } else {
        dateToken = token;
        if (code.type === 'day') date = { from: code.expr, to: code.expr };
        else if (code.type === 'range') date = code.range;
        else date = code.type;
      }
      continue;
    }

    const key = keyOf(token);
    if (key === null) {
      if (token.text !== '') words.push(token.text);
      continue;
    }
    const name = key.word.toLowerCase();
    const value = key.value.map((part) => part.text).join('');
    const lower = value.toLowerCase();
    if (!KEYS.includes(name)) {
      fail(token, `Unknown key “${key.word}:”`);
    } else if (value === '') {
      fail(token, `“${key.word}:” needs a value`);
    } else if (name === 'under') {
      const id = resolve(token, 'item', parseRef(key.value));
      setScope(token, id === null ? null : { type: 'item', id });
    } else if (name === 'in') {
      if (lower === 'trash') setScope(token, { type: 'trash' });
      else fail(token, `Unknown scope “${token.raw}”; use “in:trash”`);
    } else if (usedKeys.has(name)) {
      fail(token, `Use “${name}:” once`);
    } else {
      usedKeys.add(name);
      switch (name) {
        case 'status':
          status = readList(token, lower, STATUSES, 'status', fail);
          break;
        case 'group': {
          const group = Object.hasOwn(GROUPS, lower) ? GROUPS[lower] : undefined;
          if (group) groupBy = group;
          else fail(token, `Unknown grouping “${value}”`);
          break;
        }
        case 'sort': {
          const descending = lower.startsWith('-');
          const field = descending ? lower.slice(1) : lower;
          const sortKey = Object.hasOwn(SORTS, field) ? SORTS[field] : undefined;
          if (sortKey) sort = descending ? `-${sortKey}` : sortKey;
          else fail(token, `Unknown sort “${value}”`);
          break;
        }
      }
    }
  }

  const [first] = special;
  if (first && (people.length > 0 || special.some((entry) => entry.value !== first.value))) {
    for (const { token } of special) {
      fail(token, `“${token.raw}” can't be combined with other people`);
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.sort((a, b) => a.start - b.start) };

  const filter: ViewFilter = {};
  if (status) filter.status = status;
  if (date !== undefined) filter.date = date;
  if (first) filter.assignee = first.value;
  else if (people.length > 0) filter.assignee = people;
  if (words.length > 0) filter.text = words.join(' ');

  const checked = validateViewDef({ scope, filter, group_by: groupBy, sort });
  if (!checked.ok) {
    const errors = checked.errors.map((error) => ({
      start: 0,
      end: text.length,
      message: error.message,
    }));
    return { ok: false, errors };
  }
  return { ok: true, def: checked.def };
}

/** A `status:` comma list: known values, deduplicated; empty entries are skipped. */
function readList<K extends string>(
  token: Token,
  value: string,
  allowed: readonly K[],
  noun: string,
  fail: (token: Token, message: string) => void,
): K[] | null {
  const list: K[] = [];
  let ok = true;
  for (const entry of value.split(',')) {
    if (entry === '') continue;
    const known = allowed.find((candidate) => candidate === entry);
    if (known === undefined) {
      fail(token, `Unknown ${noun} “${entry}”`);
      ok = false;
    } else if (!list.includes(known)) {
      list.push(known);
    }
  }
  return ok ? list : null;
}

/**
 * Writes a view definition as query text in canonical order: scope (`+Area`, `+inbox`,
 * `under:Item`, `in:trash`; a person scope as `@Person`), the `@` list, `status:`, the `!` date,
 * `group:` (unless `none`), `sort:` (unless `position`), then the text — bare words when they read
 * back as the same text, else one quoted string. Refs are bare names, quoted names, or `id:<id>`,
 * whichever reads back as the same row. `all` with an empty filter is `''`.
 */
export function formatQuery(def: ViewDef, tables: Tables): string {
  const { scope, filter } = unscopePerson(def);
  const words: string[] = [];
  switch (scope.type) {
    case 'all':
      break;
    case 'inbox':
      words.push('+inbox');
      break;
    case 'area':
      words.push(formatRef('+', 'area', scope.id, tables));
      break;
    case 'item':
      words.push(formatRef('under:', 'item', scope.id, tables));
      break;
    case 'person':
      words.push(formatRef('@', 'person', scope.id, tables));
      break;
    case 'trash':
      words.push('in:trash');
      break;
  }
  const { assignee, status } = filter;
  if (assignee === 'none' || assignee === 'any') {
    words.push(`@${assignee}`);
  } else if (assignee) {
    for (const id of new Set(assignee)) words.push(formatRef('@', 'person', id, tables));
  }
  if (status) words.push(`status:${STATUSES.filter((s) => status.includes(s)).join(',')}`);
  if (filter.date !== undefined) words.push(formatDateFilter(filter.date));
  if (def.group_by !== 'none') {
    words.push(`group:${def.group_by === 'assignee' ? 'person' : def.group_by}`);
  }
  if (def.sort !== 'position') {
    const { key, descending } = parseSort(def.sort);
    words.push(`sort:${descending ? '-' : ''}${key.replace(/_at$/, '')}`);
  }
  if (filter.text) words.push(readsAsText(filter.text) ? filter.text : quote(filter.text));
  return words.join(' ');
}

/** True when `text` written bare parses back as plain text equal to it. */
function readsAsText(text: string): boolean {
  const tokens = tokenize(text);
  return (
    tokens.every(
      (token) =>
        token.sigil === null &&
        !token.escaped &&
        token.parts.every((part) => !part.quoted) &&
        keyOf(token) === null,
    ) && tokens.map((token) => token.text).join(' ') === text
  );
}

/**
 * A person scope as `all` plus `filter.assignee [id]` where that keeps its meaning: the assignee
 * filter is absent, `any`, or lists the person. A contradictory pair (the person scope with
 * `none` or a list without the person, which matches nothing) stays as it is.
 */
function unscopePerson(def: ViewDef): Pick<ViewDef, 'scope' | 'filter'> {
  const { scope, filter } = def;
  if (scope.type !== 'person') return { scope, filter };
  const { assignee } = filter;
  const keeps = assignee === undefined || assignee === 'any';
  if (keeps || (Array.isArray(assignee) && assignee.includes(scope.id))) {
    return { scope: { type: 'all' }, filter: { ...filter, assignee: [scope.id] } };
  }
  return { scope, filter };
}

/**
 * Semantic equality of two view definitions: a person scope equals `all` with that person as the
 * assignee filter; `status` and `assignee` lists compare as sets; date expressions compare
 * normalised (`today+0` is `today`; a range with no bounds is `any`); an empty text filter equals
 * none; key order and absent keys do not matter.
 */
export function sameViewDef(a: ViewDef, b: ViewDef): boolean {
  return JSON.stringify(normalForm(a)) === JSON.stringify(normalForm(b));
}

function normalForm(def: ViewDef): unknown[] {
  const { scope, filter } = unscopePerson(def);
  const set = (list: readonly string[] | undefined) => (list ? [...new Set(list)].sort() : null);
  let date: unknown = null;
  if (filter.date === 'none' || filter.date === 'any') {
    date = filter.date;
  } else if (filter.date) {
    const { from, to } = filter.date;
    date =
      from === undefined && to === undefined
        ? 'any'
        : [
            from === undefined ? null : normalizeDateExpr(from),
            to === undefined ? null : normalizeDateExpr(to),
          ];
  }
  const { assignee } = filter;
  return [
    scope.type,
    'id' in scope ? scope.id : null,
    set(filter.status),
    date,
    typeof assignee === 'string' ? assignee : set(assignee),
    filter.text || null,
    def.group_by,
    def.sort,
  ];
}
