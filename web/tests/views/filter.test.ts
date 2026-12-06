import { describe, expect, test } from 'bun:test';
import type { ViewFilter, ViewScope } from '../../src/contract.ts';
import type { Tables } from '../../src/model/tree.ts';
import { evaluateView } from '../../src/views/index.ts';
import { ids, item, lines, person, tables } from './fixtures.ts';

const TODAY = '2026-12-09'; // Wednesday; the ISO week runs 2026-12-07 to 2026-12-13.

// Flat roots, so status hiding and nesting stay out of the way. Positions follow id order.
const flat = tables({
  people: [person('ann'), person('bob')],
  items: [
    item('a', { status: 'open', date: '2026-12-01', assignee_id: 'ann', title: 'Buy PAINT' }),
    item('b', { status: 'backlog', date: '2026-12-07', body: 'call the painter' }),
    item('c', { status: 'done', kind: 'project', date: '2026-12-09', assignee_id: 'bob' }),
    item('d', { status: 'open', kind: 'project', date: '2026-12-10', title: 'Garden' }),
    item('e', { status: 'open', date: '2026-12-13', assignee_id: 'ann' }),
    item('f', { status: 'open', date: '2026-12-14' }),
    item('g', { status: 'backlog', title: 'Paintbrush' }),
  ],
});

function matching(filter: ViewFilter, data: Tables = flat, scope: ViewScope = { type: 'all' }) {
  return ids(
    evaluateView({ scope, filter, group_by: 'none', sort: 'position' }, data, { today: TODAY }),
  );
}

describe('filter keys', () => {
  test('{} matches everything', () => {
    expect(matching({})).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  test('status', () => {
    expect(matching({ status: ['backlog'] })).toEqual(['b', 'g']);
    expect(matching({ status: ['open', 'done'] })).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(matching({ status: [] })).toEqual([]);
  });

  test('kind', () => {
    expect(matching({ kind: ['project'] })).toEqual(['c', 'd']);
    expect(matching({ kind: ['task'] })).toEqual(['a', 'b', 'e', 'f', 'g']);
  });

  test('date none and any', () => {
    expect(matching({ date: 'none' })).toEqual(['g']);
    expect(matching({ date: 'any' })).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('date ranges are inclusive and exclude undated items', () => {
    expect(matching({ date: { from: '2026-12-07', to: '2026-12-10' } })).toEqual(['b', 'c', 'd']);
    expect(matching({ date: { to: '2026-12-07' } })).toEqual(['a', 'b']);
    expect(matching({ date: { from: '2026-12-13' } })).toEqual(['e', 'f']);
    expect(matching({ date: {} })).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('date ranges resolve expressions against today', () => {
    expect(matching({ date: { from: 'today', to: 'today' } })).toEqual(['c']);
    expect(matching({ date: { from: 'today-2', to: 'today+1' } })).toEqual(['b', 'c', 'd']);
    expect(matching({ date: { from: 'week_start', to: 'week_end' } })).toEqual([
      'b',
      'c',
      'd',
      'e',
    ]);
    expect(matching({ date: { to: 'today' } })).toEqual(['a', 'b', 'c']);
  });

  test('a bound that does not resolve matches nothing', () => {
    expect(matching({ date: { from: 'tomorrow' } })).toEqual([]);
  });

  test('assignee', () => {
    expect(matching({ assignee: 'none' })).toEqual(['b', 'd', 'f', 'g']);
    expect(matching({ assignee: 'any' })).toEqual(['a', 'c', 'e']);
    expect(matching({ assignee: ['bob'] })).toEqual(['c']);
    expect(matching({ assignee: ['ann', 'bob'] })).toEqual(['a', 'c', 'e']);
  });

  test('text is a case-insensitive substring of title or body', () => {
    expect(matching({ text: 'paint' })).toEqual(['a', 'b', 'g']);
    expect(matching({ text: 'PAINTER' })).toEqual(['b']);
    expect(matching({ text: 'garden' })).toEqual(['d']);
    expect(matching({ text: 'nowhere' })).toEqual([]);
  });

  test('keys combine with AND', () => {
    expect(matching({ status: ['open'], date: { to: 'week_end' } })).toEqual(['a', 'd', 'e']);
    expect(matching({ status: ['open'], assignee: ['ann'], date: { from: 'today' } })).toEqual([
      'e',
    ]);
    expect(matching({ text: 'paint', status: ['backlog'], date: 'none' })).toEqual(['g']);
  });
});

describe('status hiding', () => {
  const tree = tables({
    items: [
      item('shipped', { kind: 'project', status: 'done', position: 'a0' }),
      item('shipped-task', { parent_id: 'shipped' }),
      item('parked', { kind: 'project', status: 'backlog', position: 'a1' }),
      item('parked-task', { parent_id: 'parked' }),
      item('parked-sub', { parent_id: 'parked-task' }),
      item('live', { kind: 'project', status: 'open', position: 'a2' }),
      item('live-idea', { parent_id: 'live', status: 'backlog', position: 'a0' }),
      item('live-done', { parent_id: 'live', status: 'done', position: 'a1' }),
      item('live-done-sub', { parent_id: 'live-done' }),
      item('live-task', { parent_id: 'live', position: 'a2' }),
    ],
  });

  test('a done parent hides its open children', () => {
    expect(matching({ status: ['open'] }, tree)).not.toContain('shipped-task');
  });

  test('a backlog ancestor hides its whole subtree, through open descendants', () => {
    const shown = matching({ status: ['open'] }, tree);
    expect(shown).not.toContain('parked-task');
    expect(shown).not.toContain('parked-sub');
  });

  test('open ancestors hide nothing; a hidden middle hides what is below it', () => {
    expect(
      lines(
        evaluateView(
          {
            scope: { type: 'all' },
            filter: { status: ['open'] },
            group_by: 'none',
            sort: 'position',
          },
          tree,
          { today: TODAY },
        ),
      ),
    ).toEqual(['#', 'live', '  live-task']);
  });

  test('an allowed status does not hide', () => {
    const view = (filter: ViewFilter) =>
      lines(
        evaluateView({ scope: { type: 'all' }, filter, group_by: 'none', sort: 'position' }, tree, {
          today: TODAY,
        }),
      );
    expect(view({ status: ['open', 'done'] })).toEqual([
      '#',
      'shipped',
      '  shipped-task',
      'live',
      '  live-done',
      '    live-done-sub',
      '  live-task',
    ]);
    expect(view({ status: ['open', 'backlog'] })).toEqual([
      '#',
      'parked',
      '  parked-task',
      '    parked-sub',
      'live',
      '  live-idea',
      '  live-task',
    ]);
  });

  test('without a status key nothing is hidden', () => {
    expect(matching({}, tree)).toHaveLength(10);
  });

  test('a backlog child of an open project shows when backlog is asked for', () => {
    expect(matching({ status: ['backlog'] }, tree)).toEqual(['live-idea', 'parked']);
  });

  test("an item scope's own done header hides its descendants", () => {
    expect(matching({ status: ['open'] }, tree, { type: 'item', id: 'shipped' })).toEqual([]);
    expect(matching({}, tree, { type: 'item', id: 'shipped' })).toEqual(['shipped-task']);
  });
});
