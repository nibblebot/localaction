// Short codes shared by view queries and quick add: `+Area`, `@Person`, `!date`. One tokenizer
// (offsets, quoted segments, escapes, the "is this a code" rule), one ref resolver, and the
// date-code parser and formatter, so both surfaces read the same notation. Pure: no Solid, no DOM.
import type { ViewFilter } from '../contract.ts';
import { isValidDay } from '../views/dates.ts';
import { compareText } from '../views/sort.ts';
import { isAreaInTrash, isItemInTrash, type Tables } from './tree.ts';

/** A problem with one token; `start`/`end` are UTF-16 offsets of that token in the input. */
export interface CodeError {
  start: number;
  end: number;
  message: string;
}

export type Sigil = '+' | '@' | '!';

/** Unquoted source text, or the content of a `"…"` segment with `\"` and `\\` applied. */
export interface TokenPart {
  text: string;
  quoted: boolean;
}

/** A whitespace-separated run of the input; quoted segments keep their whitespace. */
export interface Token {
  /** Offset of the token's first character. */
  start: number;
  /** Offset just past the token (past the unit word a date code took, as in `!+3 days`). */
  end: number;
  /** `input.slice(start, end)`, as typed. */
  raw: string;
  /** Adjacent unquoted characters form one part; a leading escape backslash is dropped. */
  parts: TokenPart[];
  /** The parts' text joined: quotes removed, escapes applied. */
  text: string;
  /** The sigil when the token is a code; null for text. */
  sigil: Sigil | null;
  /** True when a leading backslash escaped a sigil (`\@home` is the text `@home`). */
  escaped: boolean;
}

/** How a code names a row: by id (`id:<id>`) or by name or title, bare or quoted. */
export type Ref = { form: 'id'; id: string } | { form: 'name'; name: string; quoted: boolean };

/** The table a ref resolves in: areas and people by name, tasks by title. */
export type RefKind = 'area' | 'person' | 'item';

export type RefResolution = { ok: true; id: string } | { ok: false; message: string };

/**
 * A parsed `!` code. `day` and the range bounds are contract date expressions (§9); a range has at
 * least one bound.
 */
export type DateCode =
  | { type: 'day'; expr: string }
  | { type: 'range'; range: { from?: string; to?: string } }
  | { type: 'none' }
  | { type: 'any' };

const SPACE_RE = /\s/;
const CODE_START_RE = /^[\p{L}\p{N}"]/u;
const UNIT_RE = /^(?:d|days?|w|weeks?)$/i;
const BARE_OFFSET_RE = /^[+-]\d+$/;
const DAY_CODE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OFFSET_CODE_RE = /^([+-])(\d+)(d|days?|w|weeks?)?$/;
const OFFSET_EXPR_RE = /^today([+-])(\d+)$/;
/** Largest offset a `today±N` expression holds (N is at most 5 digits). */
const MAX_OFFSET = 99999;

/**
 * Splits `input` at whitespace into tokens. A `"` opens a segment that runs to the next unescaped
 * `"`, whitespace included, with `\"` and `\\` as escapes; a `"` with no closing quote is a plain
 * character. A token is a code when it starts with `+`, `@`, or `!` followed by a letter, a digit,
 * or `"` (for `!`, also `+`, `-`, or `.`); a leading backslash before a sigil makes it text. A date
 * code ending in a bare `+N`/`-N` takes a following unit word (`!+3 days`) into its token.
 */
export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    if (SPACE_RE.test(input.charAt(i))) {
      i++;
      continue;
    }
    const start = i;
    const parts: TokenPart[] = [];
    let plain = '';
    while (i < input.length && !SPACE_RE.test(input.charAt(i))) {
      const segment = input.charAt(i) === '"' ? readQuoted(input, i) : null;
      if (segment) {
        if (plain) parts.push({ text: plain, quoted: false });
        plain = '';
        parts.push({ text: segment.text, quoted: true });
        i = segment.end;
      } else {
        plain += input.charAt(i);
        i++;
      }
    }
    if (plain) parts.push({ text: plain, quoted: false });
    const token = makeToken(input, start, i, parts);
    const last = tokens.at(-1);
    if (last && wantsUnit(last) && isUnitWord(token)) {
      tokens[tokens.length - 1] = {
        ...last,
        end: token.end,
        raw: input.slice(last.start, token.end),
        parts: [...last.parts, ...token.parts],
        text: last.text + token.text,
      };
    } else {
      tokens.push(token);
    }
  }
  return tokens;
}

/** The segment opened by the `"` at `open`, or null when no closing quote follows. */
function readQuoted(input: string, open: number): { text: string; end: number } | null {
  let text = '';
  let i = open + 1;
  while (i < input.length) {
    const ch = input.charAt(i);
    const next = input.charAt(i + 1);
    if (ch === '\\' && (next === '"' || next === '\\')) {
      text += next;
      i += 2;
    } else if (ch === '"') {
      return { text, end: i + 1 };
    } else {
      text += ch;
      i++;
    }
  }
  return null;
}

function isSigil(ch: string): ch is Sigil {
  return ch === '+' || ch === '@' || ch === '!';
}

function makeToken(input: string, start: number, end: number, parts: TokenPart[]): Token {
  const first = parts[0];
  let escaped = false;
  if (first && !first.quoted && first.text.charAt(0) === '\\' && isSigil(first.text.charAt(1))) {
    escaped = true;
    parts = [{ text: first.text.slice(1), quoted: false }, ...parts.slice(1)];
  }
  return {
    start,
    end,
    raw: input.slice(start, end),
    parts,
    text: parts.map((part) => part.text).join(''),
    sigil: escaped ? null : codeSigil(parts),
    escaped,
  };
}

function codeSigil(parts: TokenPart[]): Sigil | null {
  const first = parts[0];
  if (!first || first.quoted) return null;
  const sigil = first.text.charAt(0);
  if (!isSigil(sigil)) return null;
  // Adjacent unquoted text shares a part, so a second part is a quoted segment.
  if (first.text.length === 1) return parts.length > 1 ? sigil : null;
  const rest = first.text.slice(1);
  if (CODE_START_RE.test(rest)) return sigil;
  return sigil === '!' && '+-.'.includes(rest.charAt(0)) ? sigil : null;
}

/** True for a date code whose last day is a bare `+N`/`-N`, which a unit word may follow. */
function wantsUnit(token: Token): boolean {
  if (token.sigil !== '!') return false;
  const body = token.text.slice(1);
  const range = body.lastIndexOf('..');
  return BARE_OFFSET_RE.test(range < 0 ? body : body.slice(range + 2));
}

function isUnitWord(token: Token): boolean {
  const [only] = token.parts;
  return (
    token.sigil === null &&
    !token.escaped &&
    token.parts.length === 1 &&
    only !== undefined &&
    !only.quoted &&
    UNIT_RE.test(only.text)
  );
}

/** The parts of a code token after its sigil. */
export function codeParts(token: Token): TokenPart[] {
  const [first, ...rest] = token.parts;
  if (!first) return rest;
  const tail = first.text.slice(1);
  return tail ? [{ text: tail, quoted: false }, ...rest] : rest;
}

/** Reads a `<ref>`: `id:<id>`, else a name that is quoted when any part was quoted. */
export function parseRef(parts: TokenPart[]): Ref {
  const text = parts.map((part) => part.text).join('');
  const first = parts[0];
  if (first && !first.quoted && first.text.slice(0, 3).toLowerCase() === 'id:') {
    return { form: 'id', id: text.slice(3) };
  }
  return { form: 'name', name: text, quoted: parts.some((part) => part.quoted) };
}

/** The reserved word a bare ref is after `sigil` (`+inbox`, `@none`, `@any`), else null. */
export function reservedWord(sigil: Sigil, ref: Ref): 'inbox' | 'none' | 'any' | null {
  if (ref.form !== 'name' || ref.quoted) return null;
  const word = ref.name.toLowerCase();
  if (sigil === '+' && word === 'inbox') return word;
  if (sigil === '@' && (word === 'none' || word === 'any')) return word;
  return null;
}

interface Entry {
  id: string;
  name: string;
  trashed: boolean;
}

const NOUNS: Record<RefKind, { one: string; many: string; verb: string }> = {
  area: { one: 'area', many: 'areas', verb: 'named' },
  person: { one: 'person', many: 'people', verb: 'named' },
  item: { one: 'task', many: 'tasks', verb: 'titled' },
};

function entryOf(kind: RefKind, tables: Tables, id: string): Entry | null {
  switch (kind) {
    case 'area': {
      const row = tables.areas[id];
      return row ? { id, name: row.name, trashed: isAreaInTrash(tables.areas, row) } : null;
    }
    case 'person': {
      const row = tables.people[id];
      return row ? { id, name: row.name, trashed: row.deleted_at !== null } : null;
    }
    case 'item': {
      const row = tables.items[id];
      return row ? { id, name: row.title, trashed: isItemInTrash(tables, row) } : null;
    }
  }
}

function liveEntries(kind: RefKind, tables: Tables): Entry[] {
  const table = kind === 'area' ? tables.areas : kind === 'person' ? tables.people : tables.items;
  const ids = Object.keys(table);
  const out: Entry[] = [];
  for (const id of ids) {
    const entry = entryOf(kind, tables, id);
    if (entry && !entry.trashed) out.push(entry);
  }
  return out;
}

/**
 * Resolves a ref to a row id. `id:` finds the row with that id (a row in Trash only with
 * `allowTrashed`). A name takes the case-insensitive exact match among rows not in Trash; a bare
 * name with no exact match then takes a unique case-insensitive prefix. Reserved words are the
 * caller's to check first ({@link reservedWord}).
 */
export function resolveRef(
  ref: Ref,
  kind: RefKind,
  tables: Tables,
  options: { allowTrashed: boolean },
): RefResolution {
  const noun = NOUNS[kind];
  if (ref.form === 'id') {
    if (ref.id === '') return { ok: false, message: 'Add an id after “id:”' };
    const entry = entryOf(kind, tables, ref.id);
    if (!entry) return { ok: false, message: `No ${noun.one} with id “${ref.id}”` };
    if (entry.trashed && !options.allowTrashed) {
      return { ok: false, message: `“${entry.name}” is in Trash` };
    }
    return { ok: true, id: entry.id };
  }
  const live = liveEntries(kind, tables);
  const wanted = ref.name.toLowerCase();
  const exact = live.filter((entry) => entry.name.toLowerCase() === wanted);
  const [match] = exact;
  if (exact.length === 1 && match) return { ok: true, id: match.id };
  if (exact.length > 1) {
    return { ok: false, message: `${exact.length} ${noun.many} are ${noun.verb} “${ref.name}”` };
  }
  if (!ref.quoted) {
    const prefixed = live.filter((entry) => entry.name.toLowerCase().startsWith(wanted));
    const [only] = prefixed;
    if (prefixed.length === 1 && only) return { ok: true, id: only.id };
    if (prefixed.length > 1) {
      const names = prefixed
        .sort((a, b) => compareText(a.name, b.name) || (a.id < b.id ? -1 : 1))
        .map((entry) => `“${entry.name}”`);
      const more = names.length - 3;
      const list =
        more > 0
          ? `${names.slice(0, 3).join(', ')} or ${more} more`
          : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
      return { ok: false, message: `“${ref.name}” could be ${list}` };
    }
  }
  return { ok: false, message: `No ${noun.one} ${noun.verb} “${ref.name}”` };
}

/** `text` as one quoted segment, with `\` and `"` escaped. */
export function quote(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&')}"`;
}

/**
 * How a code names a row after `prefix` (`+`, `@`, or `under:`): the bare name when it is one
 * token without quotes or backslashes, is not a reserved word, and resolves exactly to this row;
 * else the quoted name when that exact name is unique to this row; else `id:<id>`.
 */
export function formatRef(
  prefix: '+' | '@' | 'under:',
  kind: RefKind,
  id: string,
  tables: Tables,
): string {
  const entry = entryOf(kind, tables, id);
  if (entry) {
    const exact = resolveRef({ form: 'name', name: entry.name, quoted: true }, kind, tables, {
      allowTrashed: false,
    });
    if (exact.ok && exact.id === id) {
      return prefix + (isBareRef(prefix, entry.name) ? entry.name : quote(entry.name));
    }
  }
  return `${prefix}id:${/^[\w-]+$/.test(id) ? id : quote(id)}`;
}

function isBareRef(prefix: '+' | '@' | 'under:', name: string): boolean {
  if (name === '' || /["\\]/.test(name)) return false;
  const tokens = tokenize(prefix + name);
  const [token] = tokens;
  if (tokens.length !== 1 || !token || token.parts.length !== 1) return false;
  if (prefix !== 'under:' && token.sigil !== prefix) return false;
  const ref = parseRef([{ text: name, quoted: false }]);
  return ref.form === 'name' && (prefix === 'under:' || reservedWord(prefix, ref) === null);
}

/**
 * Parses the text after `!` (case-insensitive): `today`, `tomorrow`, `yesterday`, `week_start`,
 * `week_end`, a real `YYYY-MM-DD`, or `+N`/`-N` with an optional unit `d|day|days|w|week|weeks`;
 * also `none`, `any`, and ranges `<d>..<d>`, `..<d>`, `<d>..`. Null when it is none of these.
 */
export function parseDateCode(body: string): DateCode | null {
  const text = body.toLowerCase();
  if (text === 'none' || text === 'any') return { type: text };
  const split = text.indexOf('..');
  if (split < 0) {
    const expr = dayExpr(text);
    return expr === null ? null : { type: 'day', expr };
  }
  const left = text.slice(0, split);
  const right = text.slice(split + 2);
  if (left === '' && right === '') return null;
  const from = left === '' ? undefined : dayExpr(left);
  const to = right === '' ? undefined : dayExpr(right);
  if (from === null || to === null) return null;
  const range: { from?: string; to?: string } = {};
  if (from !== undefined) range.from = from;
  if (to !== undefined) range.to = to;
  return { type: 'range', range };
}

/** One lowercase day code as a date expression, or null. */
function dayExpr(code: string): string | null {
  switch (code) {
    case 'today':
    case 'week_start':
    case 'week_end':
      return code;
    case 'tomorrow':
      return 'today+1';
    case 'yesterday':
      return 'today-1';
  }
  if (DAY_CODE_RE.test(code)) return isValidDay(code) ? code : null;
  const offset = OFFSET_CODE_RE.exec(code);
  if (!offset) return null;
  const unit = offset[3] ?? 'd';
  const days = Number(offset[2]) * (unit.startsWith('w') ? 7 : 1);
  if (days > MAX_OFFSET) return null;
  return days === 0 ? 'today' : `today${offset[1]}${days}`;
}

/** `today±N` with N as a plain number and `today±0` as `today`; other expressions as they are. */
export function normalizeDateExpr(expr: string): string {
  const offset = OFFSET_EXPR_RE.exec(expr);
  if (!offset) return expr;
  const n = Number(offset[2]);
  return n === 0 ? 'today' : `today${offset[1]}${n}`;
}

/**
 * A date expression as a day code (without `!`): `tomorrow`, `yesterday`, `+Nd`, `-Nd`, `today`
 * for `today±0`; anything else as it is.
 */
export function formatDateExpr(expr: string): string {
  const normal = normalizeDateExpr(expr);
  if (normal === 'today+1') return 'tomorrow';
  if (normal === 'today-1') return 'yesterday';
  const offset = OFFSET_EXPR_RE.exec(normal);
  return offset ? `${offset[1]}${offset[2]}d` : normal;
}

/**
 * A view's date filter as a `!` code: `!none`, `!any`, `!e` for a one-day range, `!e..`, `!..e`,
 * `!a..b`. A range with neither bound matches every dated item, so it is `!any`.
 */
export function formatDateFilter(date: NonNullable<ViewFilter['date']>): string {
  if (date === 'none' || date === 'any') return `!${date}`;
  const from = date.from === undefined ? undefined : normalizeDateExpr(date.from);
  const to = date.to === undefined ? undefined : normalizeDateExpr(date.to);
  if (from === undefined && to === undefined) return '!any';
  if (from === to && from !== undefined) return `!${formatDateExpr(from)}`;
  const left = from === undefined ? '' : formatDateExpr(from);
  const right = to === undefined ? '' : formatDateExpr(to);
  return `!${left}..${right}`;
}
