import { describe, expect, test } from 'bun:test';
import type { ViewScope } from '../../src/contract.ts';
import { evaluateView, type ViewResult } from '../../src/views/index.ts';
import { area, ids, item, lines, person, tables } from './fixtures.ts';

const DELETED = '2026-12-05T10:00:00.000Z';

const world = tables({
  areas: [
    area('home', { position: 'a0' }),
    area('work', { position: 'a1' }),
    area('closed', { position: 'a2', deleted_at: DELETED }),
  ],
  people: [person('ann'), person('bob')],
  items: [
    item('note', { position: 'a0' }),
    item('launch', { kind: 'project', area_id: 'work', position: 'a0' }),
    item('spec', { parent_id: 'launch', position: 'a0', assignee_id: 'ann' }),
    item('review', { parent_id: 'spec', position: 'a0', assignee_id: 'ann' }),
    item('slides', { parent_id: 'launch', position: 'a1', assignee_id: 'bob' }),
    item('paint', { area_id: 'home', position: 'a0', assignee_id: 'ann' }),
    item('ghost', { area_id: 'closed', assignee_id: 'ann' }),
    item('dropped', { area_id: 'work', position: 'a1', deleted_at: DELETED, assignee_id: 'ann' }),
    item('dropped-child', { parent_id: 'dropped', assignee_id: 'ann' }),
  ],
});

function run(scope: ViewScope): ViewResult {
  return evaluateView({ scope, filter: {}, group_by: 'none', sort: 'position' }, world, {
    today: '2026-12-09',
  });
}

describe('scopes', () => {
  test('all: every item outside Trash, nested by the tree', () => {
    expect(lines(run({ type: 'all' }))).toEqual([
      '#',
      'launch',
      '  spec',
      '    review',
      '  slides',
      'note',
      'paint',
    ]);
  });

  test('inbox: items whose root has no area', () => {
    expect(ids(run({ type: 'inbox' }))).toEqual(['note']);
  });

  test('area: items whose root is in the area, descendants included', () => {
    expect(lines(run({ type: 'area', id: 'work' }))).toEqual([
      '#',
      'launch',
      '  spec',
      '    review',
      '  slides',
    ]);
    expect(ids(run({ type: 'area', id: 'home' }))).toEqual(['paint']);
  });

  test('item: strict descendants, with the item itself left to the header', () => {
    expect(lines(run({ type: 'item', id: 'launch' }))).toEqual(['#', 'spec', '  review', 'slides']);
    expect(lines(run({ type: 'item', id: 'spec' }))).toEqual(['#', 'review']);
  });

  test('person: items assigned to the person, nested only under assigned ancestors', () => {
    expect(lines(run({ type: 'person', id: 'ann' }))).toEqual(['#', 'paint', 'spec', '  review']);
  });

  test('items in Trash stay out of every non-Trash scope', () => {
    const trashed = ['ghost', 'dropped', 'dropped-child'];
    const scopes: ViewScope[] = [
      { type: 'all' },
      { type: 'area', id: 'closed' },
      { type: 'area', id: 'work' },
      { type: 'item', id: 'dropped' },
      { type: 'person', id: 'ann' },
    ];
    for (const scope of scopes) {
      for (const id of ids(run(scope))) expect(trashed).not.toContain(id);
    }
    expect(run({ type: 'area', id: 'closed' }).groups).toEqual([]);
    expect(run({ type: 'item', id: 'dropped' }).groups).toEqual([]);
  });

  test('trash: deleted rows only, flat', () => {
    expect(lines(run({ type: 'trash' }))).toEqual(['#', 'items:dropped', 'areas:closed']);
  });
});

describe('headers', () => {
  test('area, item, and person scopes expose their own row', () => {
    expect(run({ type: 'area', id: 'work' })).toMatchObject({
      header: { table: 'areas', row: { id: 'work' } },
    });
    expect(run({ type: 'item', id: 'spec' })).toMatchObject({
      header: { table: 'items', row: { id: 'spec' } },
    });
    expect(run({ type: 'person', id: 'bob' })).toMatchObject({
      header: { table: 'people', row: { id: 'bob' } },
    });
  });

  test('a header in Trash is still exposed', () => {
    expect(run({ type: 'area', id: 'closed' })).toMatchObject({
      header: { table: 'areas', row: { id: 'closed', deleted_at: DELETED } },
    });
  });

  test('all and inbox have no header; a missing row gives none', () => {
    expect(run({ type: 'all' })).toMatchObject({ type: 'outline', header: null });
    expect(run({ type: 'inbox' })).toMatchObject({ type: 'outline', header: null });
    expect(run({ type: 'item', id: 'nope' })).toMatchObject({ header: null, groups: [] });
  });
});
