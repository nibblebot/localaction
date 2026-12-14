import { describe, expect, test } from 'bun:test';
import {
  areaChoice,
  areaFocusView,
  doneChoice,
  formatQuery,
  itemFocusView,
  onlyDone,
  personChoice,
  personFocusView,
  type ViewDef,
  withArea,
  withDone,
  withPerson,
} from '../../src/views/index.ts';
import { area, person, tables } from './fixtures.ts';

const world = tables({
  areas: [area('home', { name: 'Home' }), area('work', { name: 'Work' })],
  people: [person('ann', { name: 'Ann' }), person('dad', { name: 'Dad' })],
});

function def(partial: Partial<ViewDef>): ViewDef {
  return { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: 'position', ...partial };
}

describe('areaChoice', () => {
  test('reads the scope; a person scope spans every area; item and trash scopes have none', () => {
    expect(areaChoice(def({}))).toBe('any');
    expect(areaChoice(def({ scope: { type: 'inbox' } }))).toBe('inbox');
    expect(areaChoice(areaFocusView('home'))).toBe('area:home');
    expect(areaChoice(personFocusView('ann'))).toBe('any');
    expect(areaChoice(itemFocusView('trip', world))).toBeNull();
    expect(areaChoice(def({ scope: { type: 'trash' } }))).toBeNull();
  });
});

describe('personChoice', () => {
  test('reads a person scope or the assignee filter; trash has none', () => {
    expect(personChoice(personFocusView('ann'))).toBe('person:ann');
    expect(personChoice(def({}))).toBe('any');
    expect(personChoice(def({ filter: { assignee: 'none' } }))).toBe('none');
    expect(personChoice(def({ filter: { assignee: 'any' } }))).toBe('assigned');
    expect(personChoice(def({ filter: { assignee: ['dad'] } }))).toBe('person:dad');
    expect(personChoice(def({ filter: { assignee: ['dad', 'dad'] } }))).toBe('person:dad');
    expect(personChoice(def({ filter: { assignee: ['dad', 'ann'] } }))).toBe('several');
    expect(personChoice(areaFocusView('home'))).toBe('any');
    expect(personChoice(itemFocusView('trip', world))).toBe('any');
    expect(personChoice(def({ scope: { type: 'trash' } }))).toBeNull();
  });
});

describe('withArea', () => {
  test('on a person view: the person moves into the assignee filter (Person + Area)', () => {
    const combo = withArea(personFocusView('ann'), 'area:home');
    expect(combo).toEqual({
      scope: { type: 'area', id: 'home' },
      filter: { status: ['open', 'backlog'], assignee: ['ann'] },
      group_by: 'area',
      sort: 'date',
    });
    expect(areaChoice(combo)).toBe('area:home');
    expect(personChoice(combo)).toBe('person:ann');
    expect(formatQuery(combo, world)).toBe('+Home @Ann status:open,backlog group:area sort:date');
  });

  test('sets all, inbox, or an area, keeping every other key', () => {
    const base = def({
      scope: { type: 'area', id: 'work' },
      filter: { status: ['done'], date: 'any', assignee: 'none', text: 'x' },
      group_by: 'date',
      sort: '-title',
    });
    expect(withArea(base, 'any')).toEqual({ ...base, scope: { type: 'all' } });
    expect(withArea(base, 'inbox')).toEqual({ ...base, scope: { type: 'inbox' } });
    expect(withArea(base, 'area:home')).toEqual({ ...base, scope: { type: 'area', id: 'home' } });
    expect(base.scope).toEqual({ type: 'area', id: 'work' });
  });

  test('returns only the four view keys of a saved row', () => {
    const row = { id: 'v1', name: 'Mine', ...areaFocusView('work') };
    expect(Object.keys(withArea(row, 'inbox')).sort()).toEqual([
      'filter',
      'group_by',
      'scope',
      'sort',
    ]);
  });
});

describe('withPerson', () => {
  test('on an area view: adds the person, keeping the area, status, group, and sort', () => {
    const home = def({
      scope: { type: 'area', id: 'home' },
      filter: { status: ['open'] },
      group_by: 'status',
    });
    const combo = withPerson(home, 'person:dad');
    expect(combo).toEqual(
      def({
        scope: { type: 'area', id: 'home' },
        filter: { status: ['open'], assignee: ['dad'] },
        group_by: 'status',
      }),
    );
    expect(formatQuery(combo, world)).toBe('+Home @Dad status:open group:status');
  });

  test('none, assigned, and any set or clear the assignee filter', () => {
    const base = def({ filter: { assignee: ['ann', 'dad'], text: 'milk' }, sort: 'date' });
    expect(withPerson(base, 'none').filter).toEqual({ assignee: 'none', text: 'milk' });
    expect(withPerson(base, 'assigned').filter).toEqual({ assignee: 'any', text: 'milk' });
    expect(withPerson(base, 'any')).toEqual(def({ filter: { text: 'milk' }, sort: 'date' }));
    expect(base.filter.assignee).toEqual(['ann', 'dad']);
  });

  test('a person scope becomes all first', () => {
    expect(withPerson(personFocusView('ann'), 'person:dad')).toEqual({
      scope: { type: 'all' },
      filter: { status: ['open', 'backlog'], assignee: ['dad'] },
      group_by: 'area',
      sort: 'date',
    });
    expect(withPerson(personFocusView('ann'), 'any').scope).toEqual({ type: 'all' });
    expect(withPerson(itemFocusView('trip', world), 'none')).toEqual({
      ...itemFocusView('trip', world),
      filter: { status: ['open', 'backlog'], assignee: 'none' },
    });
  });
});

describe('doneChoice', () => {
  test('shown when the status filter allows done or is absent, hidden when it leaves done out', () => {
    expect(doneChoice(def({}))).toBe('shown');
    expect(doneChoice(def({ filter: { status: ['open', 'done'] } }))).toBe('shown');
    expect(doneChoice(areaFocusView('home'))).toBe('hidden');
    expect(doneChoice(def({ filter: { status: ['backlog'] } }))).toBe('hidden');
  });

  test('none for Trash or a filter of done alone, which hiding would empty', () => {
    expect(doneChoice(def({ scope: { type: 'trash' } }))).toBeNull();
    expect(doneChoice(def({ filter: { status: ['done'] } }))).toBeNull();
    expect(onlyDone(def({ filter: { status: ['done', 'done'] } }))).toBe(true);
    expect(onlyDone(def({ filter: { status: ['done', 'open'] } }))).toBe(false);
    expect(onlyDone(def({}))).toBe(false);
  });
});

describe('withDone', () => {
  test('showing adds done in status order and keeps every other key; hiding takes it back out', () => {
    const base = def({
      scope: { type: 'area', id: 'home' },
      filter: { status: ['backlog', 'open'], assignee: ['ann'], text: 'x' },
      group_by: 'status',
      sort: '-date',
    });
    const shown = withDone(base, true);
    expect(shown).toEqual({
      ...base,
      filter: { status: ['open', 'backlog', 'done'], assignee: ['ann'], text: 'x' },
    });
    expect(withDone(shown, false)).toEqual({
      ...base,
      filter: { status: ['open', 'backlog'], assignee: ['ann'], text: 'x' },
    });
    expect(base.filter.status).toEqual(['backlog', 'open']);
  });

  test('a def without a status filter already shows done; hiding gives open and backlog', () => {
    const all = def({ scope: { type: 'inbox' }, group_by: 'status' });
    expect(withDone(all, true)).toEqual(all);
    expect(withDone(all, false).filter).toEqual({ status: ['open', 'backlog'] });
    expect(withDone(def({ filter: { status: ['done', 'open'] } }), false).filter).toEqual({
      status: ['open'],
    });
  });

  test('a focus view toggled twice is its own definition again', () => {
    const home = areaFocusView('home');
    expect(withDone(withDone(home, true), false)).toEqual(home);
    expect(formatQuery(withDone(home, true), world)).toBe(
      '+Home status:open,backlog,done group:status',
    );
  });
});
