import { describe, expect, test } from 'bun:test';
import { shortDayLabel } from '../../src/ui/format.ts';
import { acceptSuggestion, codeCompletion, type CodeCompletion } from '../../src/ui/suggest.ts';
import { area, person, tables } from '../views/fixtures.ts';

const TODAY = '2026-12-09'; // a Wednesday
const GONE = '2026-12-02T10:00:00.000Z';

const world = tables({
  areas: [
    area('home', { name: 'Home', position: 'a1' }),
    area('work', { name: 'Work', position: 'a0', color: 'purple' }),
    area('home-office', { name: 'Home Office', position: 'a2' }),
    area('errands-1', { name: 'Errands', position: 'a3' }),
    area('errands-2', { name: 'errands', position: 'a4' }),
    area('old', { name: 'Old', position: 'a5', deleted_at: GONE }),
  ],
  people: [
    person('mum', { name: 'Mum' }),
    person('dave', { name: 'Dave' }),
    person('dad', { name: 'Dad' }),
    person('aunt', { name: 'Aunt May' }),
    person('gone', { name: 'Gone', deleted_at: GONE }),
  ],
});

/** `marked` without its `|`, and the caret where the `|` was (else at the end). */
function split(marked: string): { text: string; caret: number } {
  const at = marked.indexOf('|');
  if (at < 0) return { text: marked, caret: marked.length };
  return { text: marked.slice(0, at) + marked.slice(at + 1), caret: at };
}

function complete(marked: string, today = TODAY): CodeCompletion | null {
  const { text, caret } = split(marked);
  return codeCompletion(text, caret, world, today);
}

function ids(marked: string): string[] | null {
  return complete(marked)?.suggestions.map((suggestion) => suggestion.id) ?? null;
}

function codes(marked: string): string[] | null {
  return complete(marked)?.suggestions.map((suggestion) => suggestion.code) ?? null;
}

function pick(marked: string, id: string): { text: string; caret: number } {
  const { text, caret } = split(marked);
  const completion = codeCompletion(text, caret, world, TODAY);
  const suggestion = completion?.suggestions.find((s) => s.id === id);
  if (!completion || !suggestion) throw new Error(`${marked} does not offer ${id}`);
  return acceptSuggestion(text, completion, suggestion);
}

describe('codeCompletion', () => {
  test('a lone sigil lists every live option in base order, the reserved one last', () => {
    expect(ids('+')).toEqual([
      'area:work',
      'area:home',
      'area:home-office',
      'area:errands-1',
      'area:errands-2',
      'inbox',
    ]);
    expect(ids('@')).toEqual(['person:aunt', 'person:dad', 'person:dave', 'person:mum', 'none']);
    expect(ids('!')).toEqual([
      'date:today',
      'date:tomorrow',
      'date:yesterday',
      'date:week_start',
      'date:week_end',
    ]);
    expect(complete('Call @')).toMatchObject({
      start: 5,
      end: 6,
      sigil: '@',
      query: '',
      named: null,
    });
  });

  test('each option carries its label, icon, colour, and the code to insert', () => {
    const areas = complete('+')?.suggestions;
    expect(areas?.[0]).toStrictEqual({
      id: 'area:work',
      label: 'Work',
      icon: 'area',
      mark: { hex: '#7c5cff', icon: null },
      code: '+Work',
    });
    expect(areas?.[1]).toStrictEqual({
      id: 'area:home',
      label: 'Home',
      icon: 'area',
      mark: { hex: null, icon: null },
      code: '+Home',
    });
    expect(areas?.at(-1)).toStrictEqual({
      id: 'inbox',
      label: 'Inbox',
      icon: 'inbox',
      code: '+inbox',
    });
    const people = complete('@')?.suggestions;
    expect(people?.[1]).toStrictEqual({
      id: 'person:dad',
      label: 'Dad',
      icon: 'person',
      code: '@Dad',
    });
    expect(people?.at(-1)).toStrictEqual({
      id: 'none',
      label: 'Unassigned',
      icon: 'person',
      code: '@none',
    });
  });

  test('typing narrows the options', () => {
    // Only word starts match: "Unassigned" has a d, but no word starting with one.
    expect(ids('@D')).toEqual(['person:dad', 'person:dave']);
    expect(ids('@Da')).toEqual(['person:dad', 'person:dave']);
    expect(complete('@Da')?.query).toBe('Da');
    expect(ids('@dav')).toEqual(['person:dave']);
    expect(ids('@no')).toEqual(['none']);
    expect(ids('+ho')).toEqual(['area:home', 'area:home-office']);
    expect(ids('+off')).toEqual(['area:home-office']);
    expect(ids('+inb')).toEqual(['inbox']);
    expect(ids('!to')).toEqual(['date:today', 'date:tomorrow']);
    expect(ids('!end')).toEqual(['date:week_end']);
  });

  test('nothing matching is no completion', () => {
    expect(complete('@Zed')).toBeNull();
    expect(complete('!+3d')).toBeNull();
    expect(complete('!2026-12-25')).toBeNull();
  });

  test('the code is the token at the caret, which may run past it', () => {
    expect(complete('Call @Da| tomorrow')).toMatchObject({ start: 5, end: 8, query: 'Da' });
    expect(complete('Call @D|ad tomorrow')).toMatchObject({ start: 5, end: 9, query: 'D' });
    expect(complete('Call @|Dad tomorrow')).toMatchObject({ start: 5, end: 9, query: '' });
    expect(complete('+Home !to|m Call')).toMatchObject({
      start: 6,
      end: 10,
      sigil: '!',
      query: 'to',
    });
  });

  test('no completion outside a code', () => {
    const outside = [
      '',
      'Call',
      'Call |',
      'Call |@Dad',
      '@Dad |',
      'Call @Dad |tomorrow',
      '\\@Da',
      'a@b',
      'mail a@Dad',
      '@-x',
      '@id:',
      '@id:da',
      '+ID:home',
      '@|id:dad',
    ];
    for (const marked of outside) expect([marked, complete(marked)]).toEqual([marked, null]);
  });

  test('a quote still open at the caret narrows by what is typed inside it', () => {
    expect(complete('Call @"aunt m')).toMatchObject({ start: 5, end: 13, query: 'aunt m' });
    expect(ids('Call @"aunt m')).toEqual(['person:aunt']);
    expect(complete('@"Aunt Ma| tomorrow')).toMatchObject({ start: 0, end: 9, query: 'Aunt Ma' });
    expect(complete('@"Aunt M|ay" !today')).toMatchObject({ start: 0, end: 11, query: 'Aunt M' });
  });

  test('an unclosed quote in a plain word leaves later codes alone', () => {
    expect(complete('Read "Dune @Da')).toMatchObject({ start: 11, end: 14, query: 'Da' });
  });

  test('rows in Trash are not offered', () => {
    expect(complete('+Ol')).toBeNull();
    expect(complete('@Go')).toBeNull();
  });

  test('codes quote names that need it and use ids for names shared by several rows', () => {
    expect(codes('+ho')).toEqual(['+Home', '+"Home Office"']);
    expect(codes('+err')).toEqual(['+id:errands-1', '+id:errands-2']);
    expect(codes('@au')).toEqual(['@"Aunt May"']);
  });

  test('named is the option an exact name or reserved word already picks', () => {
    const named = (marked: string) => complete(marked)?.named;
    expect(named('@dad')).toBe('person:dad');
    expect(named('Call @D|AD tomorrow')).toBe('person:dad');
    expect(named('+home')).toBe('area:home');
    expect(named('@"Aunt May"')).toBe('person:aunt');
    expect(named('+inbox')).toBe('inbox');
    expect(named('@NONE')).toBe('none');
    expect(named('!Tomorrow')).toBe('date:tomorrow');
  });

  test('named is null for a prefix, a shared name, or an unclosed quote', () => {
    const named = (marked: string) => complete(marked)?.named;
    expect(named('@Da')).toBeNull();
    expect(named('+Hom')).toBeNull();
    expect(named('!tom')).toBeNull();
    expect(named('+Errands')).toBeNull();
    expect(named('@"Aunt May')).toBeNull();
  });

  test('date options show the day each word resolves to', () => {
    const dates = complete('!')?.suggestions.map((s) => [s.label, s.detail]);
    expect(dates).toEqual([
      ['today', shortDayLabel('2026-12-09')],
      ['tomorrow', shortDayLabel('2026-12-10')],
      ['yesterday', shortDayLabel('2026-12-08')],
      ['week_start', shortDayLabel('2026-12-07')],
      ['week_end', shortDayLabel('2026-12-13')],
    ]);
    expect(complete('!tomorrow')?.suggestions).toStrictEqual([
      {
        id: 'date:tomorrow',
        label: 'tomorrow',
        detail: shortDayLabel('2026-12-10'),
        icon: 'calendar',
        code: '!tomorrow',
      },
    ]);
  });

  test('without a valid today the date words have no day', () => {
    const dates = complete('!', 'someday')?.suggestions;
    expect(dates?.map((s) => s.id)).toHaveLength(5);
    expect(dates?.some((s) => 'detail' in s)).toBe(false);
  });
});

describe('acceptSuggestion', () => {
  test('replaces the code and adds a space at the end of the text', () => {
    expect(pick('Call @Da', 'person:dad')).toEqual({ text: 'Call @Dad ', caret: 10 });
    expect(pick('!tom', 'date:tomorrow')).toEqual({ text: '!tomorrow ', caret: 10 });
    expect(pick('@"aunt m', 'person:aunt')).toEqual({ text: '@"Aunt May" ', caret: 12 });
  });

  test('reuses the whitespace after the code and puts the caret past it', () => {
    expect(pick('Call @Da| tomorrow', 'person:dave')).toEqual({
      text: 'Call @Dave tomorrow',
      caret: 11,
    });
    expect(pick('Call @D|a tomorrow', 'person:dad')).toEqual({
      text: 'Call @Dad tomorrow',
      caret: 10,
    });
    expect(pick('+ho|\tCall', 'area:home-office')).toEqual({
      text: '+"Home Office"\tCall',
      caret: 15,
    });
    expect(pick('@"Aunt Ma| tomorrow', 'person:aunt')).toEqual({
      text: '@"Aunt May" tomorrow',
      caret: 12,
    });
  });
});
