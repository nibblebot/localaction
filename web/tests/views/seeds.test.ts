// The six seed views, read from the migrations in order (rows they insert, then the filters
// they update), behave as contract §9 describes.
import { describe, expect, test } from 'bun:test';
import { evaluateView, validateViewDef, type ViewDef } from '../../src/views/index.ts';
import { area, item, lines, person, tables } from './fixtures.ts';

const migrations = new URL('../../../internal/store/migrations/', import.meta.url);
const names = (
  await Array.fromAsync(new Bun.Glob('*.sql').scan(Bun.fileURLToPath(migrations)))
).sort();
const scripts = await Promise.all(names.map((name) => Bun.file(new URL(name, migrations)).text()));

const SEED_ROW = /\('(\w+)', '[^']*', '\w+', '([^']*)', '([^']*)',\s*'(\w+)',\s*'(-?\w+)',/g;
const FILTER_UPDATE = /UPDATE views\s+SET filter = '([^']*)'[^;]*?WHERE id = '(\w+)'/g;

function seedViews(): Map<string, ViewDef> {
  const rows = new Map<string, { scope: string; filter: string; group_by: string; sort: string }>();
  for (const sql of scripts) {
    for (const [, id = '', scope = '', filter = '', group_by = '', sort = ''] of sql.matchAll(
      SEED_ROW,
    )) {
      rows.set(id, { scope, filter, group_by, sort });
    }
    for (const [, filter = '', id = ''] of sql.matchAll(FILTER_UPDATE)) {
      const row = rows.get(id);
      if (!row) throw new Error(`update of unknown seed view ${id}`);
      row.filter = filter;
    }
  }
  const views = new Map<string, ViewDef>();
  for (const [id, row] of rows) {
    const checked = validateViewDef({
      scope: JSON.parse(row.scope),
      filter: JSON.parse(row.filter),
      group_by: row.group_by,
      sort: row.sort,
    });
    if (!checked.ok) throw new Error(`seed view ${id}: ${JSON.stringify(checked.errors)}`);
    views.set(id, checked.def);
  }
  return views;
}

const seeds = seedViews();

function seed(id: string): ViewDef {
  const def = seeds.get(id);
  if (!def) throw new Error(`no seed view ${id}`);
  return def;
}

const TODAY = '2026-12-09'; // Wednesday
const at = (day: number) => `2026-12-0${day}T12:00:00.000Z`;

const world = tables({
  areas: [
    area('home', { name: 'Home', position: 'a1' }),
    area('work', { name: 'Work', position: 'a0' }),
    area('old', { name: 'Old', position: 'a2', deleted_at: at(6) }),
  ],
  people: [person('ann'), person('ex', { deleted_at: at(7) })],
  items: [
    // Inbox
    item('in-open', { position: 'a0', date: '2026-12-08' }),
    item('in-backlog', { position: 'a1', status: 'backlog' }),
    item('in-done', { position: 'a2', status: 'done', date: '2026-12-09', completed_at: at(3) }),
    item('in-parent', { position: 'a3' }),
    item('in-child', { parent_id: 'in-parent', status: 'done', completed_at: at(2) }),
    item('call', { position: 'a4', date: '2026-12-09' }),
    item('trashed', { position: 'a5', date: '2026-12-09', deleted_at: at(5) }),
    // Work
    item('launch', { area_id: 'work', position: 'a0', date: '2026-12-11' }),
    item('spec', { parent_id: 'launch', position: 'a0', date: '2026-12-09' }),
    item('ideas', { parent_id: 'launch', position: 'a1', status: 'backlog' }),
    item('shipped', { area_id: 'work', position: 'a1', status: 'done', completed_at: at(4) }),
    item('leftover', { parent_id: 'shipped', position: 'a0', date: '2026-12-09' }),
    item('stale', { parent_id: 'shipped', position: 'a1', status: 'backlog' }),
    // Home
    item('water', { area_id: 'home', position: 'a2', date: '2026-12-09' }),
    item('paint', { area_id: 'home', position: 'a3', date: '2026-12-13' }),
    item('garden', { area_id: 'home', position: 'a4', date: '2026-12-20' }),
    item('someday', { area_id: 'home', position: 'a5', status: 'backlog' }),
    item('sketch', { parent_id: 'someday', position: 'a0', status: 'backlog' }),
    item('plan', { parent_id: 'someday', position: 'a1' }),
    item('tile', { area_id: 'home', position: 'a6', date: '2026-12-15' }),
    item('fence', { area_id: 'home', position: 'a7', date: '2026-12-16' }),
    // In the deleted area
    item('ghost', { area_id: 'old', date: '2026-12-09' }),
  ],
});

function show(id: string): string[] {
  return lines(evaluateView(seed(id), world, { today: TODAY }));
}

describe('seed views from the migrations', () => {
  test('all six are present and valid', () => {
    expect([...seeds.keys()]).toEqual(['inbox', 'today', 'week', 'backlog', 'trash', 'logbook']);
  });

  test('Inbox: open and backlog Inbox items by status, in outline order', () => {
    // "in-done" and the done child "in-child" stay out.
    expect(show('inbox')).toEqual([
      '# Open',
      'in-open',
      'in-parent',
      'call',
      '# Backlog',
      'in-backlog',
    ]);
  });

  test('Logbook: done items by area, most recently completed first, with their open subtasks', () => {
    // "in-child" is a top-level row: its parent is open. "leftover" is open, so it comes along
    // under "shipped"; the backlog "stale" does not.
    expect(show('logbook')).toEqual([
      '# Inbox',
      'in-done',
      'in-child',
      '# Work',
      'shipped',
      '  leftover',
    ]);
  });

  test('Today: open items due today or overdue, by area, by date', () => {
    // "leftover" is due but hidden by its done parent; "ghost" and "trashed" are in Trash;
    // "launch" is due Friday, so its due child "spec" is a top-level row.
    expect(show('today')).toEqual([
      '# Inbox',
      'in-open',
      'call',
      '# Work',
      'spec',
      '# Home',
      'water',
    ]);
  });

  test('This Week: open items due by today+6, in date groups', () => {
    // Ties on date fall back to position: "water" (a2) before "call" (a4). "fence" and "garden"
    // are due after next Tuesday.
    expect(show('week')).toEqual([
      '# Overdue',
      'in-open',
      '# Today',
      'water',
      'call',
      '# Friday',
      'launch',
      '  spec',
      '# Sunday',
      'paint',
      '# Tuesday',
      'tile',
    ]);
  });

  test('This Week on a Sunday runs on to Saturday', () => {
    const days = tables({
      items: [
        item('sun', { position: 'a0', date: '2026-12-06' }),
        item('mon', { position: 'a1', date: '2026-12-07' }),
        item('sat', { position: 'a2', date: '2026-12-12' }),
        item('next-sun', { position: 'a3', date: '2026-12-13' }),
      ],
    });
    expect(lines(evaluateView(seed('week'), days, { today: '2026-12-06' }))).toEqual([
      '# Today',
      'sun',
      '# Tomorrow',
      'mon',
      '# Saturday',
      'sat',
    ]);
  });

  test('Backlog: backlog items by area with their open subtasks; a backlog child of an open task is a top-level row', () => {
    // "stale" is hidden by its done parent; "plan" is open, so it comes along under "someday".
    expect(show('backlog')).toEqual([
      '# Inbox',
      'in-backlog',
      '# Work',
      'ideas',
      '# Home',
      'someday',
      '  sketch',
      '  plan',
    ]);
  });

  test('Trash: own-deleted areas, items, and people, most recent first', () => {
    // "ghost" is in Trash only through its area, so only the area is listed.
    expect(show('trash')).toEqual(['#', 'people:ex', 'areas:old', 'items:trashed']);
  });
});
