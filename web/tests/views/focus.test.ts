import { describe, expect, test } from 'bun:test';
import {
  areaFocusView,
  evaluateView,
  itemFocusView,
  personFocusView,
  validateViewDef,
} from '../../src/views/index.ts';
import { area, item, lines, person, tables } from './fixtures.ts';

const world = tables({
  areas: [area('work', { name: 'Work', position: 'a0' }), area('home', { position: 'a1' })],
  people: [person('ann', { name: 'Ann' })],
  items: [
    item('launch', { area_id: 'work', position: 'a0' }),
    item('spec', { parent_id: 'launch', position: 'a0', assignee_id: 'ann', date: '2026-12-11' }),
    item('ideas', { parent_id: 'launch', position: 'a1', status: 'backlog', assignee_id: 'ann' }),
    item('review', { parent_id: 'spec', position: 'a0', status: 'done' }),
    item('shipped', { area_id: 'work', position: 'a1', status: 'done' }),
    item('leftover', { parent_id: 'shipped', assignee_id: 'ann', date: '2026-12-01' }),
    item('paint', { area_id: 'home', assignee_id: 'ann', date: '2026-12-10' }),
    item('filed', { assignee_id: 'ann', status: 'done' }),
    item('inbox-note', { assignee_id: 'ann' }),
  ],
});

const ctx = { today: '2026-12-09' };

describe('unsaved focus views', () => {
  test('area: its open and backlog items, grouped by status, nested in outline order', () => {
    // "review" and "shipped" are done; "leftover" is hidden by its done parent.
    const result = evaluateView(areaFocusView('work'), world, ctx);
    expect(result).toMatchObject({ header: { table: 'areas', row: { id: 'work' } } });
    expect(lines(result)).toEqual(['# Open', 'launch', '  spec', '  ideas']);
  });

  test('task: its open and backlog descendants grouped by status, the item as header', () => {
    const result = evaluateView(itemFocusView('launch', world), world, ctx);
    expect(result).toMatchObject({ header: { table: 'items', row: { id: 'launch' } } });
    expect(lines(result)).toEqual(['# Open', 'spec', '# Backlog', 'ideas']);
    expect(lines(evaluateView(itemFocusView('spec', world), world, ctx))).toEqual([]);
  });

  test('a done task, or a task under one, shows every descendant instead of nothing', () => {
    expect(lines(evaluateView(itemFocusView('shipped', world), world, ctx))).toEqual([
      '# Open',
      'leftover',
    ]);
    expect(itemFocusView('leftover', world).filter).toEqual({});
    expect(itemFocusView('spec', world).filter).toEqual({ status: ['open', 'backlog'] });
  });

  test('person: open and backlog items assigned to them, by area, by date', () => {
    // "filed" is done; "leftover" is hidden by its done parent.
    const result = evaluateView(personFocusView('ann'), world, ctx);
    expect(result).toMatchObject({ header: { table: 'people', row: { id: 'ann' } } });
    expect(lines(result)).toEqual([
      '# Inbox',
      'inbox-note',
      '# Work',
      'spec',
      'ideas',
      '# home',
      'paint',
    ]);
  });

  test('every focus view is a valid definition, so it can be saved as a row', () => {
    for (const def of [
      areaFocusView('work'),
      itemFocusView('launch', world),
      itemFocusView('shipped', world),
      personFocusView('ann'),
    ]) {
      expect(validateViewDef(def)).toEqual({ ok: true, def });
    }
  });
});
