import { describe, expect, test } from 'bun:test';
import type { GroupBy } from '../../src/contract.ts';
import type { Tables } from '../../src/model/tree.ts';
import { evaluateView, type ViewResult } from '../../src/views/index.ts';
import { area, item, lines, person, tables } from './fixtures.ts';

function grouped(data: Tables, groupBy: GroupBy, today = '2026-12-09'): ViewResult {
  return evaluateView(
    { scope: { type: 'all' }, filter: {}, group_by: groupBy, sort: 'position' },
    data,
    { today },
  );
}

function keys(result: ViewResult): string[] {
  return result.groups.map((group) => group.key);
}

describe('group_by', () => {
  const data = tables({
    // Positions run against names and ids, so order can only come from position.
    areas: [
      area('a1', { name: 'Zeta', position: 'a0' }),
      area('a2', { name: 'Alpha', position: 'a2' }),
      area('a3', { name: 'Empty', position: 'a1' }),
    ],
    people: [
      person('p1', { name: 'zoe' }),
      person('p2', { name: 'adam' }),
      person('p3', { name: 'Mia' }),
    ],
    items: [
      item('t1', { area_id: 'a2', status: 'done', assignee_id: 'p1' }),
      item('t2', { area_id: 'a1', status: 'backlog', assignee_id: 'p2' }),
      item('t3', { parent_id: 't2', status: 'open' }),
      item('t4', { status: 'done' }),
      item('t5', { assignee_id: 'p3' }),
    ],
  });

  test('none: one unlabelled group', () => {
    const result = grouped(data, 'none');
    expect(keys(result)).toEqual(['all']);
    expect(lines(result)).toEqual(['#', 't1', 't2', '  t3', 't4', 't5']);
  });

  test('status: Open, Backlog, Done, empty groups omitted', () => {
    const result = grouped(data, 'status');
    expect(lines(result)).toEqual([
      '# Open',
      't5',
      '# Backlog',
      't2',
      '  t3',
      '# Done',
      't1',
      't4',
    ]);
    expect(keys(result)).toEqual(['open', 'backlog', 'done']);
    expect(
      lines(grouped(tables({ items: [item('x', { status: 'done' }), item('y')] }), 'status')),
    ).toEqual(['# Open', 'y', '# Done', 'x']);
  });

  test('area: Inbox, then areas by position', () => {
    const result = grouped(data, 'area');
    expect(lines(result)).toEqual(['# Inbox', 't4', 't5', '# Zeta', 't2', '  t3', '# Alpha', 't1']);
    expect(keys(result)).toEqual(['inbox', 'area:a1', 'area:a2']);
  });

  test('area: a nested-out top-level row groups by its root area', () => {
    const result = evaluateView(
      { scope: { type: 'all' }, filter: { assignee: 'none' }, group_by: 'area', sort: 'position' },
      data,
      { today: '2026-12-09' },
    );
    expect(lines(result)).toEqual(['# Inbox', 't4', '# Zeta', 't3']);
  });

  test('assignee: Unassigned, then people by name, ignoring letter case', () => {
    const result = grouped(data, 'assignee');
    expect(lines(result)).toEqual([
      '# Unassigned',
      't4',
      '# adam',
      't2',
      '  t3',
      '# Mia',
      't5',
      '# zoe',
      't1',
    ]);
    expect(keys(result)).toEqual(['unassigned', 'person:p2', 'person:p3', 'person:p1']);
  });

  test('a reference to a row the client lacks gets its own trailing group', () => {
    const result = grouped(
      tables({
        people: [person('p1', { name: 'Ann' })],
        items: [item('x', { assignee_id: 'p1' }), item('y', { assignee_id: 'gone' })],
      }),
      'assignee',
    );
    expect(result.groups.map(({ key, label }) => [key, label])).toEqual([
      ['person:p1', 'Ann'],
      ['person:gone', 'gone'],
    ]);
  });
});

describe('group_by date', () => {
  // One root task per day from 2026-12-01 to 2026-12-21, plus one undated task.
  const days = Array.from({ length: 21 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const data = tables({
    items: [...days.map((date) => item(`d${date.slice(8)}`, { date })), item('undated')],
  });

  function buckets(today: string): string[] {
    const result = grouped(data, 'date', today);
    if (result.type !== 'outline') throw new Error('expected an outline');
    return result.groups.map(
      (group) => `${group.label}: ${group.rows.map((row) => row.item.id).join(' ')}`,
    );
  }

  test('midweek: Overdue, Today, Tomorrow, the next five days by weekday, Later, No date', () => {
    expect(buckets('2026-12-09')).toEqual([
      'Overdue: d01 d02 d03 d04 d05 d06 d07 d08',
      'Today: d09',
      'Tomorrow: d10',
      'Friday: d11',
      'Saturday: d12',
      'Sunday: d13',
      'Monday: d14',
      'Tuesday: d15',
      'Later: d16 d17 d18 d19 d20 d21',
      'No date: undated',
    ]);
    expect(keys(grouped(data, 'date', '2026-12-09'))).toEqual([
      'overdue',
      'today',
      'tomorrow',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      'later',
      'none',
    ]);
  });

  test('on a Sunday, Tomorrow is Monday and the days through Saturday get weekday groups', () => {
    expect(buckets('2026-12-06')).toEqual([
      'Overdue: d01 d02 d03 d04 d05',
      'Today: d06',
      'Tomorrow: d07',
      'Tuesday: d08',
      'Wednesday: d09',
      'Thursday: d10',
      'Friday: d11',
      'Saturday: d12',
      'Later: d13 d14 d15 d16 d17 d18 d19 d20 d21',
      'No date: undated',
    ]);
    expect(keys(grouped(data, 'date', '2026-12-06'))).toEqual([
      'overdue',
      'today',
      'tomorrow',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      'later',
      'none',
    ]);
  });

  test('on a Saturday the days run on into next week', () => {
    expect(buckets('2026-12-12')).toEqual([
      'Overdue: d01 d02 d03 d04 d05 d06 d07 d08 d09 d10 d11',
      'Today: d12',
      'Tomorrow: d13',
      'Monday: d14',
      'Tuesday: d15',
      'Wednesday: d16',
      'Thursday: d17',
      'Friday: d18',
      'Later: d19 d20 d21',
      'No date: undated',
    ]);
  });

  test('days that cross the new year keep their weekday groups', () => {
    const turn = tables({
      items: [
        item('dec31', { date: '2026-12-31' }),
        item('jan2', { date: '2027-01-02' }),
        item('jan4', { date: '2027-01-04' }),
        item('jan5', { date: '2027-01-05' }),
      ],
    });
    expect(lines(grouped(turn, 'date', '2026-12-29'))).toEqual([
      '# Thursday',
      'dec31',
      '# Saturday',
      'jan2',
      '# Monday',
      'jan4',
      '# Later',
      'jan5',
    ]);
  });
});
