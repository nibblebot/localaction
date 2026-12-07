// Quick add: a new task typed as one line, with the view-query codes for where it goes,
// who it is for, and when: `Buy milk +Home @Dad !tomorrow`. Pure: no Solid, no DOM.
import {
  codeParts,
  type CodeError,
  parseDateCode,
  parseRef,
  reservedWord,
  resolveRef,
  type Sigil,
  type Token,
  tokenize,
} from '../model/codes.ts';
import type { Tables } from '../model/tree.ts';
import { resolveDateExpr } from '../views/index.ts';

export type QuickAddParse =
  | { ok: true; title: string; area?: string | null; assignee?: string | null; date?: string }
  | { ok: false; errors: CodeError[] };

const NOUNS: Record<Sigil, string> = { '+': 'area', '@': 'person', '!': 'date' };

/**
 * Splits quick-add text into a title and its codes, at most one of each:
 *
 * - `+Area` sets `area` to the area id; `+inbox` sets it to null (Inbox).
 * - `@Person` sets `assignee` to the person id; `@none` sets it to null.
 * - `!date` sets `date` to a day resolved against `today`: `today`, `tomorrow`, `yesterday`,
 *   `week_start`, `week_end`, `YYYY-MM-DD`, `+3d`, `-1w`, `!+3 days`, ….
 *
 * A key absent from the result means the text had no such code. The title is the rest of the text
 * as typed (an escaped sigil loses its backslash; query keys such as `under:` are plain words),
 * with whitespace runs collapsed and trimmed. Refs resolve as in view queries, except that rows in Trash
 * are errors, as are date ranges, `!none`, `!any`, `@any`, a repeated code, and an empty title.
 *
 * @throws RangeError when `today` is not a real `YYYY-MM-DD` day and a date code needs it.
 */
export function parseQuickAdd(text: string, tables: Tables, today: string): QuickAddParse {
  const errors: CodeError[] = [];
  const fail = (token: Token, message: string) => {
    errors.push({ start: token.start, end: token.end, message });
  };
  const seen = new Set<Sigil>();
  const words: string[] = [];
  let area: string | null | undefined;
  let assignee: string | null | undefined;
  let date: string | undefined;

  for (const token of tokenize(text)) {
    if (token.sigil === null) {
      words.push(token.escaped ? token.raw.slice(1) : token.raw);
      continue;
    }
    if (seen.has(token.sigil)) {
      fail(token, `“${token.raw}” is a second ${NOUNS[token.sigil]}`);
      continue;
    }
    seen.add(token.sigil);
    if (token.sigil === '!') {
      const code = parseDateCode(token.text.slice(1));
      const day = code?.type === 'day' ? resolveDateExpr(code.expr, today) : null;
      if (day !== null) date = day;
      else if (code === null || code.type === 'day') fail(token, `“${token.raw}” is not a date`);
      else fail(token, `“${token.raw}” only works in view queries`);
      continue;
    }
    const ref = parseRef(codeParts(token));
    const word = reservedWord(token.sigil, ref);
    if (word === 'inbox') {
      area = null;
    } else if (word === 'none') {
      assignee = null;
    } else if (word === 'any') {
      fail(token, `“${token.raw}” only works in view queries`);
    } else {
      const kind = token.sigil === '+' ? 'area' : 'person';
      const resolved = resolveRef(ref, kind, tables, { allowTrashed: false });
      if (!resolved.ok) fail(token, resolved.message);
      else if (kind === 'area') area = resolved.id;
      else assignee = resolved.id;
    }
  }

  const title = words.join(' ').replace(/\s+/g, ' ').trim();
  if (title === '') errors.push({ start: 0, end: text.length, message: 'Add a title' });
  if (errors.length > 0) return { ok: false, errors };
  const result: QuickAddParse = { ok: true, title };
  if (area !== undefined) result.area = area;
  if (assignee !== undefined) result.assignee = assignee;
  if (date !== undefined) result.date = date;
  return result;
}
