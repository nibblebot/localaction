import { describe, expect, test } from 'bun:test';
import type { Sort } from '../../src/contract.ts';
import type { Tables } from '../../src/model/tree.ts';
import { evaluateView, parseSort } from '../../src/views/index.ts';
import { ids, item, lines, tables } from './fixtures.ts';

function sorted(data: Tables, sort: Sort): string[] {
  return ids(
    evaluateView({ scope: { type: 'all' }, filter: {}, group_by: 'none', sort }, data, {
      today: '2026-12-09',
    }),
  );
}

const T = (day: number) => `2026-12-0${day}T09:00:00.000Z`;

// Each column is ordered differently from the ids and from the positions.
const data = tables({
  items: [
    item('w', {
      position: 'a2',
      title: 'Task 10',
      date: '2026-12-12',
      created_at: T(3),
      updated_at: T(1),
    }),
    item('x', {
      position: 'a0',
      title: 'apple',
      date: null,
      created_at: T(1),
      updated_at: T(4),
      status: 'done',
      completed_at: T(5),
    }),
    item('y', {
      position: 'a3',
      title: 'Task 2',
      date: '2026-12-01',
      created_at: T(4),
      updated_at: T(2),
    }),
    item('z', {
      position: 'a1',
      title: 'Banana',
      date: '2026-12-05',
      created_at: T(2),
      updated_at: T(3),
      status: 'done',
      completed_at: T(6),
    }),
  ],
});

describe('sort', () => {
  const cases: [Sort, string[]][] = [
    ['position', ['x', 'z', 'w', 'y']],
    ['-position', ['y', 'w', 'z', 'x']],
    ['date', ['y', 'z', 'w', 'x']],
    ['-date', ['w', 'z', 'y', 'x']],
    ['title', ['x', 'z', 'y', 'w']],
    ['-title', ['w', 'y', 'z', 'x']],
    ['created_at', ['x', 'z', 'w', 'y']],
    ['-created_at', ['y', 'w', 'z', 'x']],
    ['updated_at', ['w', 'y', 'z', 'x']],
    ['-updated_at', ['x', 'z', 'y', 'w']],
    ['completed_at', ['x', 'z', 'w', 'y']],
    ['-completed_at', ['z', 'x', 'w', 'y']],
  ];

  for (const [sort, expected] of cases) {
    test(`${sort} (nulls last, ties by position)`, () => {
      expect(sorted(data, sort)).toEqual(expected);
    });
  }

  test('deleted_at is null outside Trash, so rows fall back to position in either direction', () => {
    expect(sorted(data, 'deleted_at')).toEqual(['x', 'z', 'w', 'y']);
    expect(sorted(data, '-deleted_at')).toEqual(['x', 'z', 'w', 'y']);
  });

  test('ties fall back to ascending (position, id) whatever the direction', () => {
    const ties = tables({
      items: [
        item('b', { position: 'a1', date: '2026-12-09' }),
        item('c', { position: 'a0', date: '2026-12-09' }),
        item('a', { position: 'a1', date: '2026-12-09' }),
        item('d', { position: 'a0', date: '2026-12-10' }),
      ],
    });
    expect(sorted(ties, 'date')).toEqual(['c', 'a', 'b', 'd']);
    expect(sorted(ties, '-date')).toEqual(['d', 'c', 'a', 'b']);
  });

  test('titles compare by letters before case and by number value', () => {
    const titled = tables({
      items: [
        item('1', { title: 'Item 10' }),
        item('2', { title: 'item 9' }),
        item('3', { title: 'Zebra' }),
        item('4', { title: 'aardvark' }),
      ],
    });
    expect(sorted(titled, 'title')).toEqual(['4', '2', '1', '3']);
  });

  test('siblings are sorted with the same key', () => {
    const tree = tables({
      items: [
        item('root', { kind: 'project' }),
        item('k1', { parent_id: 'root', position: 'a0', date: '2026-12-11' }),
        item('k2', { parent_id: 'root', position: 'a1', date: null }),
        item('k3', { parent_id: 'root', position: 'a2', date: '2026-12-10' }),
      ],
    });
    expect(
      lines(
        evaluateView(
          { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: '-date' },
          tree,
          {
            today: '2026-12-09',
          },
        ),
      ),
    ).toEqual(['#', 'root', '  k1', '  k3', '  k2']);
  });

  test('parseSort splits the key from the direction', () => {
    expect(parseSort('-completed_at')).toEqual({ key: 'completed_at', descending: true });
    expect(parseSort('title')).toEqual({ key: 'title', descending: false });
  });
});
