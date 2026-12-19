import { describe, expect, test } from 'bun:test';
import type { GroupBy, ViewScope } from '../../src/contract.ts';
import {
  areaOutline,
  areaPath,
  isAreaInTrash,
  isItemInTrash,
  subAreas,
} from '../../src/model/tree.ts';
import { evaluateView } from '../../src/views/index.ts';
import { area, ids, item, lines, tables } from './fixtures.ts';

const DELETED = '2026-12-05T10:00:00.000Z';

// Outline: Home (a0) > Garage (a0), Kitchen (a1); Work (a1) > Plans (a0); Zoo (a2). Insertion
// order and names run against positions, so order can only come from position.
const world = tables({
  areas: [
    area('zoo', { name: 'Zoo', position: 'a2' }),
    area('work', { name: 'Work', position: 'a1' }),
    area('home', { name: 'Home', position: 'a0' }),
    area('kitchen', { name: 'Kitchen', position: 'a1', parent_id: 'home' }),
    area('garage', { name: 'Garage', position: 'a0', parent_id: 'home' }),
    area('plans', { name: 'Plans', position: 'a0', parent_id: 'work' }),
  ],
  items: [
    item('inbox', { position: 'a0' }),
    item('hall', { area_id: 'home', position: 'a0' }),
    item('stove', { area_id: 'kitchen', position: 'a0' }),
    item('stove-child', { parent_id: 'stove', position: 'a0' }),
    item('tools', { area_id: 'garage', position: 'a0' }),
    item('roadmap', { area_id: 'plans', position: 'a0' }),
    item('lion', { area_id: 'zoo', position: 'a0' }),
  ],
});

function run(scope: ViewScope, groupBy: GroupBy = 'none') {
  return evaluateView({ scope, filter: {}, group_by: groupBy, sort: 'position' }, world, {
    today: '2026-12-09',
  });
}

describe('area tree helpers', () => {
  test('areaOutline: top-level by position, each followed by its sub-areas', () => {
    expect(areaOutline(world.areas).map((a) => a.id)).toEqual([
      'home',
      'garage',
      'kitchen',
      'work',
      'plans',
      'zoo',
    ]);
  });

  test('areaOutline treats an area whose parent is missing as top-level', () => {
    const t = tables({
      areas: [area('a', { position: 'a0' }), area('orphan', { position: 'a1', parent_id: 'gone' })],
    });
    expect(areaOutline(t.areas).map((a) => a.id)).toEqual(['a', 'orphan']);
    expect(areaPath(t.areas, t.areas.orphan!).map((a) => a.id)).toEqual(['orphan']);
  });

  test('subAreas lists children in position order, deleted included', () => {
    const t = tables({
      areas: [
        area('p'),
        area('b', { parent_id: 'p', position: 'a1', deleted_at: DELETED }),
        area('a', { parent_id: 'p', position: 'a0' }),
      ],
    });
    expect(subAreas(t.areas, 'p').map((a) => a.id)).toEqual(['a', 'b']);
    expect(subAreas(t.areas, 'a')).toEqual([]);
  });

  test('areaPath of a sub-area is [parent, area]', () => {
    expect(areaPath(world.areas, world.areas.kitchen!).map((a) => a.name)).toEqual([
      'Home',
      'Kitchen',
    ]);
    expect(areaPath(world.areas, world.areas.home!).map((a) => a.name)).toEqual(['Home']);
  });

  test('an area is in Trash through its own or its parent area deletion', () => {
    const t = tables({
      areas: [
        area('p', { deleted_at: DELETED }),
        area('s', { parent_id: 'p' }),
        area('live'),
        area('cycle1', { parent_id: 'cycle2' }),
        area('cycle2', { parent_id: 'cycle1' }),
      ],
      items: [item('i', { area_id: 's' }), item('j', { area_id: 'live' })],
    });
    expect(isAreaInTrash(t.areas, t.areas.p!)).toBe(true);
    expect(isAreaInTrash(t.areas, t.areas.s!)).toBe(true);
    expect(isAreaInTrash(t.areas, t.areas.live!)).toBe(false);
    expect(isAreaInTrash(t.areas, t.areas.cycle1!)).toBe(false);
    expect(isItemInTrash(t, t.items.i!)).toBe(true);
    expect(isItemInTrash(t, t.items.j!)).toBe(false);
  });
});

describe('area scope includes sub-areas', () => {
  test('a top-level area shows its own items and its sub-areas’ items', () => {
    expect(lines(run({ type: 'area', id: 'home' }))).toEqual([
      '#',
      'hall',
      'stove',
      '  stove-child',
      'tools',
    ]);
  });

  test('a sub-area shows only its own items', () => {
    expect(lines(run({ type: 'area', id: 'kitchen' }))).toEqual(['#', 'stove', '  stove-child']);
  });

  test('items under a sub-area of a deleted parent area leave every view but Trash', () => {
    const t = tables({
      areas: [area('p', { deleted_at: DELETED }), area('s', { parent_id: 'p' })],
      items: [item('x', { area_id: 's' })],
    });
    const view = (scope: ViewScope) =>
      lines(
        evaluateView({ scope, filter: {}, group_by: 'none', sort: 'position' }, t, {
          today: '2026-12-09',
        }),
      );
    expect(view({ type: 'all' })).toEqual([]);
    expect(view({ type: 'area', id: 's' })).toEqual([]);
    expect(view({ type: 'area', id: 'p' })).toEqual([]);
  });

  test('Trash lists only areas deleted themselves', () => {
    const t = tables({
      areas: [area('p', { deleted_at: DELETED }), area('s', { parent_id: 'p' })],
    });
    expect(
      ids(
        evaluateView(
          { scope: { type: 'trash' }, filter: {}, group_by: 'none', sort: 'position' },
          t,
          {
            today: '2026-12-09',
          },
        ),
      ),
    ).toEqual(['areas:p']);
  });
});

describe('group_by area', () => {
  test('Inbox, then areas in outline order, sub-areas labelled Parent › Sub', () => {
    const result = run({ type: 'all' }, 'area');
    expect(result.groups.map((g) => [g.key, g.label])).toEqual([
      ['inbox', 'Inbox'],
      ['area:home', 'Home'],
      ['area:garage', 'Home › Garage'],
      ['area:kitchen', 'Home › Kitchen'],
      ['area:plans', 'Work › Plans'],
      ['area:zoo', 'Zoo'],
    ]);
  });

  test('area scope grouped by area splits a parent from its sub-areas', () => {
    const result = run({ type: 'area', id: 'home' }, 'area');
    expect(lines(result)).toEqual([
      '# Home',
      'hall',
      '# Home › Garage',
      'tools',
      '# Home › Kitchen',
      'stove',
      '  stove-child',
    ]);
  });
});
