import { describe, expect, test } from 'bun:test';
import { parseQuickAdd, type QuickAddParse } from '../../src/ui/quickadd.ts';
import type { CodeError } from '../../src/views/index.ts';
import { area, person, tables } from '../views/fixtures.ts';

const TODAY = '2026-12-09'; // a Wednesday
const GONE = '2026-12-02T10:00:00.000Z';

const world = tables({
  areas: [
    area('home', { name: 'Home' }),
    area('home-office', { name: 'Home Office' }),
    area('work', { name: 'Work' }),
    area('errands-1', { name: 'Errands' }),
    area('errands-2', { name: 'errands' }),
    area('inbox-area', { name: 'Inbox' }),
    area('old', { name: 'Old', deleted_at: GONE }),
  ],
  people: [
    person('ann', { name: 'Ann' }),
    person('anna', { name: 'Anna' }),
    person('dad', { name: 'Dad' }),
    person('gone', { name: 'Gone', deleted_at: GONE }),
  ],
});

function parse(text: string) {
  return parseQuickAdd(text, world, TODAY);
}

function errors(text: string): CodeError[] {
  const result = parse(text);
  if (result.ok) throw new Error(`${text} parsed: ${JSON.stringify(result)}`);
  return result.errors;
}

function messages(text: string): string[] {
  return errors(text).map((error) => error.message);
}

describe('parseQuickAdd', () => {
  test('a plain title is trimmed with whitespace runs collapsed; no codes, no keys', () => {
    expect(parse('  Buy \t  milk  ')).toEqual({ ok: true, title: 'Buy milk' });
  });

  test('area, person, and date codes in any order, removed from the title', () => {
    const expected: QuickAddParse = {
      ok: true,
      title: 'Buy milk',
      area: 'home',
      assignee: 'dad',
      date: '2026-12-10',
    };
    expect(parse('+Home @Dad !tomorrow Buy milk')).toEqual(expected);
    expect(parse('Buy !tomorrow milk @Dad +Home')).toEqual(expected);
    expect(parse('@dad Buy +home milk !TOMORROW')).toEqual(expected);
  });

  test('+inbox and @none are null; a quoted name with spaces resolves', () => {
    expect(parse('Call +inbox @none')).toEqual({
      ok: true,
      title: 'Call',
      area: null,
      assignee: null,
    });
    expect(parse('Desk +"Home Office"')).toEqual({ ok: true, title: 'Desk', area: 'home-office' });
    expect(parse('Sort +"Inbox"')).toEqual({ ok: true, title: 'Sort', area: 'inbox-area' });
  });

  test('refs: exact beats prefix, then a unique prefix', () => {
    expect(parse('x @ann')).toMatchObject({ assignee: 'ann' });
    expect(parse('x @anna')).toMatchObject({ assignee: 'anna' });
    expect(parse('x @da +wo')).toMatchObject({ assignee: 'dad', area: 'work' });
    expect(parse('x +id:work')).toMatchObject({ area: 'work' });
  });

  test('date codes resolve against today', () => {
    const dates: [string, string][] = [
      ['!today', '2026-12-09'],
      ['!yesterday', '2026-12-08'],
      ['!week_start', '2026-12-07'],
      ['!week_end', '2026-12-13'],
      ['!2026-12-25', '2026-12-25'],
      ['!+3', '2026-12-12'],
      ['!+3d', '2026-12-12'],
      ['!+3 days', '2026-12-12'],
      ['!+3 Days', '2026-12-12'],
      ['!-1w', '2026-12-02'],
      ['!+2 weeks', '2026-12-23'],
      ['!+0', '2026-12-09'],
    ];
    for (const [code, date] of dates) {
      expect(parse(`Run ${code}`)).toEqual({ ok: true, title: 'Run', date });
    }
    expect(parse('Run !+3 days later')).toEqual({
      ok: true,
      title: 'Run later',
      date: '2026-12-12',
    });
  });

  test('escapes and quotes stay in the title as typed, minus an escaping backslash', () => {
    expect(parse('Email \\@home team')).toEqual({ ok: true, title: 'Email @home team' });
    expect(parse('Read "Dune" +Home')).toEqual({ ok: true, title: 'Read "Dune"', area: 'home' });
    expect(parse('"@Dad +Home" note')).toEqual({ ok: true, title: '"@Dad +Home" note' });
    expect(parse('Buy 2" pipe +Work')).toEqual({ ok: true, title: 'Buy 2" pipe', area: 'work' });
  });

  test('text that only looks like a code, and query keys, are title words', () => {
    expect(parse('C++ rocks !!! + @ a@b')).toEqual({ ok: true, title: 'C++ rocks !!! + @ a@b' });
    expect(parse('under:x status:open in:trash re: y')).toEqual({
      ok: true,
      title: 'under:x status:open in:trash re: y',
    });
  });
});

describe('parseQuickAdd errors', () => {
  test('unresolved, ambiguous, and trashed refs', () => {
    expect(errors('Buy +Nowhere milk')).toEqual([
      { start: 4, end: 12, message: 'No area named “Nowhere”' },
    ]);
    expect(messages('x @Zed')).toEqual(['No person named “Zed”']);
    expect(messages('x +hom')).toEqual(['“hom” could be “Home” or “Home Office”']);
    expect(messages('x +errands')).toEqual(['2 areas are named “errands”']);
    expect(messages('x +"Hom"')).toEqual(['No area named “Hom”']);
    expect(messages('x +Old')).toEqual(['No area named “Old”']);
    expect(messages('x +id:old')).toEqual(['“Old” is in Trash']);
    expect(messages('x @id:gone')).toEqual(['“Gone” is in Trash']);
    expect(messages('x +id:ghost')).toEqual(['No area with id “ghost”']);
  });

  test('invalid dates, including impossible calendar days', () => {
    expect(errors('x !2026-02-30')).toEqual([
      { start: 2, end: 13, message: '“!2026-02-30” is not a date' },
    ]);
    expect(messages('x !someday')).toEqual(['“!someday” is not a date']);
    expect(messages('x !+100000')).toEqual(['“!+100000” is not a date']);
  });

  test('ranges, !none, !any, and @any only work in view queries', () => {
    expect(messages('x !..today')).toEqual(['“!..today” only works in view queries']);
    expect(messages('x !today..+3 days')).toEqual(['“!today..+3 days” only works in view queries']);
    expect(messages('x !none')).toEqual(['“!none” only works in view queries']);
    expect(messages('x !any')).toEqual(['“!any” only works in view queries']);
    expect(messages('x @any')).toEqual(['“@any” only works in view queries']);
  });

  test('a repeated code', () => {
    expect(errors('x +Home +Work')).toEqual([
      { start: 8, end: 13, message: '“+Work” is a second area' },
    ]);
    expect(messages('x @Dad @none')).toEqual(['“@none” is a second person']);
    expect(messages('x !today !+1 week')).toEqual(['“!+1 week” is a second date']);
  });

  test('an empty title', () => {
    expect(errors('+Home @Dad')).toEqual([{ start: 0, end: 10, message: 'Add a title' }]);
    expect(errors('')).toEqual([{ start: 0, end: 0, message: 'Add a title' }]);
    expect(messages('   ')).toEqual(['Add a title']);
  });

  test('every error is reported, in input order', () => {
    expect(messages('+Nowhere @Zed !soon')).toEqual([
      'No area named “Nowhere”',
      'No person named “Zed”',
      '“!soon” is not a date',
      'Add a title',
    ]);
  });
});
