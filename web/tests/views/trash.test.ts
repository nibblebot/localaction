import { describe, expect, test } from 'bun:test';
import type { GroupBy, Sort, ViewFilter, ViewScope } from '../../src/contract.ts';
import type { Tables } from '../../src/model/tree.ts';
import { evaluateView, type ViewResult } from '../../src/views/index.ts';
import { area, ids, item, lines, person, tables } from './fixtures.ts';

const at = (day: number) => `2026-12-0${day}T12:00:00.000Z`;

function view(
  data: Tables,
  scope: ViewScope,
  filter: ViewFilter = {},
  groupBy: GroupBy = 'none',
  sort: Sort = '-deleted_at',
): ViewResult {
  return evaluateView({ scope, filter, group_by: groupBy, sort }, data, { today: '2026-12-09' });
}

describe('Trash', () => {
  test('deleting an area hides its items everywhere but lists only the area', () => {
    const data = tables({
      areas: [area('home', { deleted_at: at(3) }), area('work')],
      people: [person('ann')],
      items: [
        item('paint', { area_id: 'home', assignee_id: 'ann' }),
        item('walls', { parent_id: 'paint', assignee_id: 'ann' }),
        item('report', { area_id: 'work', assignee_id: 'ann' }),
      ],
    });
    expect(ids(view(data, { type: 'all' }))).toEqual(['report']);
    expect(ids(view(data, { type: 'area', id: 'home' }))).toEqual([]);
    expect(ids(view(data, { type: 'item', id: 'paint' }))).toEqual([]);
    expect(ids(view(data, { type: 'person', id: 'ann' }))).toEqual(['report']);
    expect(lines(view(data, { type: 'trash' }))).toEqual(['#', 'areas:home']);
  });

  test('a deleted item is listed without the descendants it takes along', () => {
    const data = tables({
      items: [
        item('trip', { kind: 'project', deleted_at: at(4) }),
        item('book', { parent_id: 'trip' }),
        item('pack', { parent_id: 'trip', deleted_at: at(2) }),
      ],
    });
    expect(ids(view(data, { type: 'all' }))).toEqual([]);
    // "book" is only in Trash through its parent; "pack" has its own deleted_at, so it is listed
    // as a flat row beside its parent.
    expect(lines(view(data, { type: 'trash' }))).toEqual(['#', 'items:trip', 'items:pack']);
  });

  test('deleted people are listed; their items stay where they were', () => {
    const data = tables({
      people: [person('ann', { deleted_at: at(5) })],
      items: [item('call', { assignee_id: 'ann' })],
    });
    expect(ids(view(data, { type: 'all' }))).toEqual(['call']);
    expect(ids(view(data, { type: 'person', id: 'ann' }))).toEqual(['call']);
    expect(lines(view(data, { type: 'trash' }))).toEqual(['#', 'people:ann']);
  });

  const mixed = tables({
    areas: [area('garden', { name: 'Garden', body: 'roses', deleted_at: at(2), position: 'a1' })],
    people: [person('gus', { name: 'Gus', deleted_at: at(6) })],
    items: [
      item('seeds', { title: 'Order seeds', deleted_at: at(4), date: '2026-12-01' }),
      item('rake', { kind: 'project', title: 'Rake', deleted_at: at(1), status: 'done' }),
      item('kept', { title: 'Kept garden task' }),
    ],
  });

  test('rows of every table sort together by deleted_at', () => {
    expect(lines(view(mixed, { type: 'trash' }))).toEqual([
      '#',
      'people:gus',
      'items:seeds',
      'areas:garden',
      'items:rake',
    ]);
    expect(lines(view(mixed, { type: 'trash' }, {}, 'none', 'title'))).toEqual([
      '#',
      'areas:garden',
      'people:gus',
      'items:seeds',
      'items:rake',
    ]);
  });

  test('sorting on a column areas or people lack puts them last', () => {
    expect(lines(view(mixed, { type: 'trash' }, {}, 'none', 'date'))).toEqual([
      '#',
      'items:seeds',
      'items:rake',
      'areas:garden',
      'people:gus',
    ]);
  });

  test('filters narrow Trash; areas and people have no status, kind, date, or assignee', () => {
    expect(ids(view(mixed, { type: 'trash' }, { text: 'GARDEN' }))).toEqual(['areas:garden']);
    expect(ids(view(mixed, { type: 'trash' }, { text: 'roses' }))).toEqual(['areas:garden']);
    expect(ids(view(mixed, { type: 'trash' }, { text: 'gus' }))).toEqual(['people:gus']);
    expect(ids(view(mixed, { type: 'trash' }, { status: ['done'] }))).toEqual(['items:rake']);
    expect(ids(view(mixed, { type: 'trash' }, { kind: ['task'] }))).toEqual(['items:seeds']);
    expect(ids(view(mixed, { type: 'trash' }, { date: 'none' }))).toEqual([
      'people:gus',
      'areas:garden',
      'items:rake',
    ]);
    expect(ids(view(mixed, { type: 'trash' }, { date: 'any' }))).toEqual(['items:seeds']);
    expect(ids(view(mixed, { type: 'trash' }, { assignee: 'none' }))).toHaveLength(4);
  });

  test('grouped Trash puts items in their groups, then Areas, then People', () => {
    const result = view(mixed, { type: 'trash' }, {}, 'kind');
    expect(lines(result)).toEqual([
      '# Projects',
      'items:rake',
      '# Tasks',
      'items:seeds',
      '# Areas',
      'areas:garden',
      '# People',
      'people:gus',
    ]);
    expect(result.groups.map((group) => group.key)).toEqual(['project', 'task', 'areas', 'people']);
  });
});
