// Filtering and ranking for the palette and the searchable pickers. Pure.

/** Anything listed in a searchable list: matched on its label, then its keywords. */
export interface Rankable {
  label: string;
  /** Extra words that match with less weight (e.g. an action id, a breadcrumb). */
  keywords?: string;
}

/** Lowercase without diacritics, so `cafe` finds `Café`. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function wordStarts(text: string, token: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(token, from);
    if (at < 0) return false;
    if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1]!)) return true;
    from = at + 1;
  }
}

function tokenScore(label: string, keywords: string, token: string): number {
  if (label.startsWith(token)) return 100;
  if (wordStarts(label, token)) return 60;
  if (label.includes(token)) return 30;
  if (wordStarts(keywords, token)) return 20;
  if (keywords.includes(token)) return 10;
  return 0;
}

/**
 * How well `entry` matches `query`: 0 when some whitespace-separated token of the query matches
 * neither the label nor the keywords; otherwise the sum per token of the best match kind (label
 * prefix > label word prefix > label substring > keyword word prefix > keyword substring), plus a
 * bonus for a label equal to the whole query. Case- and diacritic-insensitive.
 */
export function matchScore(entry: Rankable, query: string): number {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;
  const label = fold(entry.label);
  const keywords = fold(entry.keywords ?? '');
  let score = label === tokens.join(' ') ? 1000 : 0;
  for (const token of tokens) {
    const s = tokenScore(label, keywords, token);
    if (s === 0) return 0;
    score += s;
  }
  return score;
}

/**
 * True when every whitespace-separated token of `query` starts a word of the label or keywords
 * (an empty query matches everything). Case- and diacritic-insensitive.
 */
export function startsWords(entry: Rankable, query: string): boolean {
  const label = fold(entry.label);
  const keywords = fold(entry.keywords ?? '');
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => wordStarts(label, token) || wordStarts(keywords, token));
}

/**
 * The entries matching `query`, best first; equal scores keep their input order, so callers list
 * entries in their preferred order (current target's actions, then navigation, …). An empty query
 * keeps every entry in input order. At most `limit` entries.
 */
export function rankEntries<T extends Rankable>(
  entries: readonly T[],
  query: string,
  limit = Number.POSITIVE_INFINITY,
): T[] {
  return entries
    .map((entry, index) => ({ entry, index, score: matchScore(entry, query) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((r) => r.entry);
}
