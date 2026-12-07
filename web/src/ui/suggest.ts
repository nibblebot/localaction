// Completion for the codes typed into an add field (quick add, the view's add field): the `+area`,
// `@person`, or `!date` code at the caret, the options it could name narrowed by what is typed so
// far, and the text once one is picked. Pure: no Solid, no DOM.
import {
  codeParts,
  formatRef,
  parseDateCode,
  parseRef,
  reservedWord,
  resolveRef,
  type Sigil,
  type Token,
  tokenize,
} from '../model/codes.ts';
import { comparePosition, type Tables } from '../model/tree.ts';
import { isValidDay, resolveDateExpr } from '../views/index.ts';
import { colorHex, rowName, shortDayLabel } from './format.ts';
import type { IconName } from './Icon.tsx';
import { rankEntries, startsWords, type Rankable } from './rank.ts';

/** One option for the code under the caret. */
export interface CodeSuggestion {
  /** Unique within one list: `area:<id>`, `person:<id>`, `inbox`, `none`, `date:<word>`. */
  id: string;
  /**
   * The area or person name (`rowName`), `Inbox`, `Unassigned`, or the date word (`tomorrow`,
   * `week_end`).
   */
  label: string;
  /** Date words only: the day it resolves to today, as `shortDayLabel` ("Tue, Dec 8"). */
  detail?: string;
  /** 'area' | 'inbox' | 'person' | 'calendar'. */
  icon: IconName;
  /** Areas only: the area colour (`colorHex`), shown as a dot instead of the icon. */
  dot?: string | null;
  /**
   * The code that replaces the typed one: `formatRef` output (`+Home`, `@"Aunt May"`, `@id:p1`),
   * `+inbox`, `@none`, `!tomorrow`.
   */
  code: string;
}

/** The code being typed at the caret and its matching options. */
export interface CodeCompletion {
  /** Offset of the code's sigil. */
  start: number;
  /** Offset just past the code's token (may lie past the caret). */
  end: number;
  sigil: '+' | '@' | '!';
  /** Typed text between the sigil and the caret, quotes removed and escapes applied. */
  query: string;
  /** Matching options, best first; never empty. */
  suggestions: CodeSuggestion[];
  /**
   * Id of the suggestion the typed code already names exactly (Enter then submits instead of
   * accepting), else null.
   */
  named: string | null;
}

/** The words a `!` code completes to, in the order they are offered. */
const DATE_WORDS: readonly string[] = ['today', 'tomorrow', 'yesterday', 'week_start', 'week_end'];

const SPACE_RE = /\s/;

/** A suggestion as ranked: matched on its label, then its keywords. */
interface Option extends Rankable {
  suggestion: CodeSuggestion;
}

/**
 * The completion for the code at `caret` in `text`, or null when the caret is not in a code or
 * nothing matches.
 *
 * The code is the token around the caret as {@link tokenize} splits it, except that a lone sigil
 * counts as a code and, in a code, a quote nothing closes opens a segment still being typed (so
 * `@"Aunt Ma` narrows by `Aunt Ma`). An `id:` ref gets no completion. The options are the live
 * areas in sidebar order then Inbox for `+`, the live people by name then Unassigned for `@`, and
 * the date words with the day each resolves to against `today` for `!`: those where every word of
 * the query starts a word of the option ({@link startsWords}), ranked by {@link rankEntries}.
 */
export function codeCompletion(
  text: string,
  caret: number,
  tables: Tables,
  today: string,
): CodeCompletion | null {
  const typed = typedToken(text, caret);
  if (!typed) return null;
  const { start, end } = typed;
  const sigil = text.charAt(start);
  if (!isSigil(sigil)) return null;
  // The whole token as the tokenizer reads it; a lone sigil is text there, so it is not read.
  const tokens = end > start + 1 ? tokenize(text.slice(start, end)) : [];
  const [code] = tokens;
  if (code && (code.sigil !== sigil || parseRef(codeParts(code)).form === 'id')) return null;
  const query = typedQuery(text, start, caret);
  const matching = options(sigil, tables, today).filter((option) => startsWords(option, query));
  const suggestions = rankEntries(matching, query).map((option) => option.suggestion);
  if (suggestions.length === 0) return null;
  const named = code && tokens.length === 1 && !typed.open ? namedId(sigil, code, tables) : null;
  return {
    start,
    end,
    sigil,
    query,
    suggestions,
    named: suggestions.some((suggestion) => suggestion.id === named) ? named : null,
  };
}

/**
 * `text` with the completion's code replaced by `suggestion.code` and one space after it
 * (whitespace already after the code is reused, else a space is inserted); `caret` lands after
 * that space.
 */
export function acceptSuggestion(
  text: string,
  completion: CodeCompletion,
  suggestion: CodeSuggestion,
): { text: string; caret: number } {
  const rest = text.slice(completion.end);
  const after = SPACE_RE.test(rest.charAt(0)) ? rest : ` ${rest}`;
  return {
    text: text.slice(0, completion.start) + suggestion.code + after,
    caret: completion.start + suggestion.code.length + 1,
  };
}

function isSigil(ch: string): ch is Sigil {
  return ch === '+' || ch === '@' || ch === '!';
}

/**
 * The token holding the caret (`start < caret <= end`), split at whitespace outside quoted segments
 * as {@link tokenize} splits it. A quote nothing closes is a plain character there; in a code it
 * instead opens a segment running to the end of the text (`open`), and the token ends at the first
 * whitespace at or after both the caret and that quote, where the tokenizer would end it.
 */
function typedToken(
  text: string,
  caret: number,
): { start: number; end: number; open: boolean } | null {
  let start = -1;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (SPACE_RE.test(ch)) {
      if (i >= caret) break;
      start = -1;
      i++;
      continue;
    }
    if (start < 0) {
      if (i >= caret) break;
      start = i;
    }
    if (ch === '"') {
      const close = closingQuote(text, i);
      if (close >= 0) {
        i = close + 1;
        continue;
      }
      if (tokenize(text.slice(start, i + 1))[0]?.sigil) {
        return { start, end: spaceFrom(text, Math.max(caret, i)), open: true };
      }
    }
    i++;
  }
  return start < 0 ? null : { start, end: i, open: false };
}

/** Offset of the quote closing the segment opened at `open` (`\"` and `\\` escaped), else -1. */
function closingQuote(text: string, open: number): number {
  for (let i = open + 1; i < text.length; i++) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (ch === '\\' && (next === '"' || next === '\\')) i++;
    else if (ch === '"') return i;
  }
  return -1;
}

/** Offset of the first whitespace at or after `from`, else the text's length. */
function spaceFrom(text: string, from: number): number {
  let i = from;
  while (i < text.length && !SPACE_RE.test(text.charAt(i))) i++;
  return i;
}

/**
 * The code text between the sigil at `start` and `caret`, quotes removed and escapes applied. In a
 * code every quote outside a segment opens one, closed or still being typed.
 */
function typedQuery(text: string, start: number, caret: number): string {
  let query = '';
  let quoted = false;
  for (let i = start + 1; i < caret; i++) {
    const ch = text.charAt(i);
    const next = text.charAt(i + 1);
    if (quoted && ch === '\\' && i + 1 < caret && (next === '"' || next === '\\')) {
      query += next;
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else {
      query += ch;
    }
  }
  return query;
}

function toOption(suggestion: CodeSuggestion, keywords?: string): Option {
  return { label: suggestion.label, keywords, suggestion };
}

/** Every option for `sigil`, in the order equal matches keep. */
function options(sigil: Sigil, tables: Tables, today: string): Option[] {
  switch (sigil) {
    case '+':
      return [
        ...Object.values(tables.areas)
          .filter((area) => area.deleted_at === null)
          .sort(comparePosition)
          .map((area) =>
            toOption({
              id: `area:${area.id}`,
              label: rowName(area),
              icon: 'area',
              dot: colorHex(area.color),
              code: formatRef('+', 'area', area.id, tables),
            }),
          ),
        toOption({ id: 'inbox', label: 'Inbox', icon: 'inbox', code: '+inbox' }),
      ];
    case '@':
      return [
        ...Object.values(tables.people)
          .filter((person) => person.deleted_at === null)
          .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
          .map((person) =>
            toOption({
              id: `person:${person.id}`,
              label: rowName(person),
              icon: 'person',
              code: formatRef('@', 'person', person.id, tables),
            }),
          ),
        toOption({ id: 'none', label: 'Unassigned', icon: 'person', code: '@none' }, 'none'),
      ];
    case '!': {
      const valid = isValidDay(today);
      return DATE_WORDS.map((word) => {
        const suggestion: CodeSuggestion = {
          id: `date:${word}`,
          label: word,
          icon: 'calendar',
          code: `!${word}`,
        };
        const date = valid ? parseDateCode(word) : null;
        const day = date?.type === 'day' ? resolveDateExpr(date.expr, today) : null;
        if (day !== null) suggestion.detail = shortDayLabel(day);
        return toOption(suggestion);
      });
    }
  }
}

/**
 * The suggestion id the code token names exactly: `+inbox`/`@none`, a name equal (ignoring case) to
 * exactly one live row's, or a date word; null for a prefix, an ambiguous name, or anything else.
 */
function namedId(sigil: Sigil, code: Token, tables: Tables): string | null {
  if (sigil === '!') {
    const word = code.text.slice(1).toLowerCase();
    return DATE_WORDS.includes(word) ? `date:${word}` : null;
  }
  const ref = parseRef(codeParts(code));
  const reserved = reservedWord(sigil, ref);
  if (reserved === 'inbox' || reserved === 'none') return reserved;
  if (reserved !== null || ref.form !== 'name') return null;
  const kind = sigil === '+' ? 'area' : 'person';
  // A quoted ref resolves by exact name only, never by prefix.
  const exact = resolveRef({ form: 'name', name: ref.name, quoted: true }, kind, tables, {
    allowTrashed: false,
  });
  return exact.ok ? `${kind}:${exact.id}` : null;
}
