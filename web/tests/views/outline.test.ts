import { describe, expect, test } from 'bun:test';
import type { GroupBy, Sort, ViewFilter, ViewScope } from '../../src/contract.ts';
import { evaluateView } from '../../src/views/index.ts';
import { item, lines, person, tables } from './fixtures.ts';

const tree = tables({
  items: [
    item('trip', { title: 'Trip', position: 'a0' }),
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

  test('a match brings its subtree, matching or not', () => {
    // Only "Trip" contains "i" among the roots; "Pack" does not, yet it shows with its children.
    expect(outline({ text: 'i' })).toEqual([
      '#',
      'trip',
      '  book',
      '  pack',
      '    bag',
      '    socks',
    ]);
  });

  test('the subtree leaves out Trash and the statuses a status filter leaves out', () => {
    const dad = tables({
      people: [person('dad')],
      items: [
        item('setup', { date: '2026-12-09', assignee_id: 'dad' }),
        item('clothes', { parent_id: 'setup', position: 'a0' }),
        item('shelves', { parent_id: 'clothes' }),
        item('kitchen', { parent_id: 'setup', position: 'a1', status: 'done' }),
        item('rug', { parent_id: 'setup', position: 'a2', deleted_at: '2026-12-08T09:00:00.000Z' }),
      ],
    });
    const view = (scope: ViewScope, filter: ViewFilter) =>
      lines(
        evaluateView({ scope, filter, group_by: 'none', sort: 'position' }, dad, {
          today: '2026-12-09',
        }),
      );
    // Today's and a person's shapes: the undated, unassigned subtasks come along.
    const shown = ['#', 'setup', '  clothes', '    shelves'];
    expect(view({ type: 'all' }, { status: ['open'], date: { to: 'today' } })).toEqual(shown);
    expect(view({ type: 'person', id: 'dad' }, { status: ['open', 'backlog'] })).toEqual(shown);
    expect(view({ type: 'person', id: 'dad' }, {})).toEqual([...shown, '  kitchen']);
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
    // "Pack" is done and top-level here; its subtree stays under it, in Done.
    expect(outline({ text: 'a' }, 'status')).toEqual([
      '# Open',
      'taxes',
      '# Done',
      'pack',
      '  bag',
      '  socks',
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
