import { describe, expect, test } from 'bun:test';
import { fold, matchScore, rankEntries, type Rankable } from '../../src/ui/rank.ts';

const labels = (entries: readonly Rankable[]): string[] => entries.map((e) => e.label);

describe('matchScore', () => {
  test('an empty query matches everything', () => {
    expect(matchScore({ label: 'Anything' }, '')).toBeGreaterThan(0);
    expect(matchScore({ label: 'Anything' }, '   ')).toBeGreaterThan(0);
  });

  test('every token must match the label or the keywords', () => {
    expect(matchScore({ label: 'Set date' }, 'set da')).toBeGreaterThan(0);
    expect(matchScore({ label: 'Set date' }, 'set colour')).toBe(0);
    expect(matchScore({ label: 'Change colour', keywords: 'color.set' }, 'color')).toBeGreaterThan(
      0,
    );
  });

  test('label prefix > word prefix > substring > keyword', () => {
    const prefix = matchScore({ label: 'Delete' }, 'del');
    const word = matchScore({ label: 'Undo delete' }, 'del');
    const inner = matchScore({ label: 'Model' }, 'del');
    const keyword = matchScore({ label: 'Remove', keywords: 'delete' }, 'del');
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(inner);
    expect(inner).toBeGreaterThan(keyword);
    expect(keyword).toBeGreaterThan(0);
  });

  test('case- and diacritic-insensitive', () => {
    expect(fold('Café Ünïcode')).toBe('cafe unicode');
    expect(matchScore({ label: 'Café' }, 'CAFE')).toBeGreaterThan(0);
  });
});

describe('rankEntries', () => {
  const entries: Rankable[] = [
    { label: 'Rename' },
    { label: 'Delete' },
    { label: 'Inbox', keywords: 'view open go' },
    { label: 'Home', keywords: 'area open go' },
    { label: 'Open', keywords: 'open' },
    { label: 'Buy paint for the home office', keywords: 'task open go' },
  ];

  test('an empty query keeps input order', () => {
    expect(labels(rankEntries(entries, ''))).toEqual(labels(entries));
  });

  test('best match first; ties keep input order', () => {
    expect(labels(rankEntries(entries, 'home'))).toEqual(['Home', 'Buy paint for the home office']);
    expect(labels(rankEntries(entries, 'open'))).toEqual([
      'Open',
      'Inbox',
      'Home',
      'Buy paint for the home office',
    ]);
  });

  test('an exact label beats a longer one that starts the same', () => {
    const ranked = rankEntries([{ label: 'Today list' }, { label: 'Today' }], 'today');
    expect(labels(ranked)).toEqual(['Today', 'Today list']);
  });

  test('multi-word queries narrow', () => {
    expect(labels(rankEntries(entries, 'paint office'))).toEqual(['Buy paint for the home office']);
    expect(rankEntries(entries, 'paint garage')).toEqual([]);
  });

  test('limit', () => {
    expect(rankEntries(entries, '', 2)).toHaveLength(2);
  });
});
