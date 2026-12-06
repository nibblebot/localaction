import { describe, expect, test } from 'bun:test';
import type { GroupBy, Sort, ViewFilter } from '../../src/contract.ts';
import { evaluateView } from '../../src/views/index.ts';
import { item, lines, tables } from './fixtures.ts';

const tree = tables({
  items: [
    item('trip', { kind: 'project', title: 'Trip', position: 'a0' }),
    item('book', { parent_id: 'trip', title: 'Book flights', position: 'a0', date: '2026-12-20' }),
    item('pack', { parent_id: 'trip', title: 'Pack', position: 'a1', status: 'done' }),
    item('bag', { parent_id: 'pack', title: 'Find bag', position: 'a0', date: '2026-12-11' }),
    item('socks', { parent_id: 'pack', title: 'Buy socks', position: 'a1', date: '2026-12-10' }),
    item('taxes', { title: 'Taxes', position: 'a1' }),
  ],
});

function outline(filter: ViewFilter, groupBy: GroupBy = 'none', sort: Sort = 'position') {
  return lines(
    evaluateView({ scope: { type: 'all' }, filter, group_by: groupBy, sort }, tree, {
      today: '2026-12-09',
    }),
  );
}

describe('rendering forest', () => {
  test('matching descendants nest under matching ancestors', () => {
    expect(outline({})).toEqual(['#', 'trip', '  book', '  pack', '    bag', '    socks', 'taxes']);
  });

  test('a match nests under its nearest displayed ancestor, skipping non-matching ones', () => {
    // "Pack" does not match "i", so "Find bag" nests directly under "Trip".
    expect(outline({ text: 'i' })).toEqual(['#', 'trip', '  bag', '  book']);
  });

  test('a match without a displayed ancestor is a top-level row', () => {
    expect(outline({ date: 'any' })).toEqual(['#', 'bag', 'book', 'socks']);
  });

  test('group_by partitions top-level rows; nested rows stay with their parent', () => {
    expect(outline({}, 'status')).toEqual([
      '# Open',
      'trip',
      '  book',
      '  pack',
      '    bag',
      '    socks',
      'taxes',
    ]);
    // "Pack" is done and top-level here; its open match "Find bag" stays under it, in Done.
    expect(outline({ text: 'a' }, 'status')).toEqual([
      '# Open',
      'taxes',
      '# Done',
      'pack',
      '  bag',
    ]);
  });

  test('siblings follow the view sort, like top-level rows', () => {
    expect(outline({}, 'none', 'date')).toEqual([
      '#',
      'trip',
      '  book',
      '  pack',
      '    socks',
      '    bag',
      'taxes',
    ]);
    expect(outline({}, 'none', '-title')).toEqual([
      '#',
      'trip',
      '  pack',
      '    bag',
      '    socks',
      '  book',
      'taxes',
    ]);
  });
});
