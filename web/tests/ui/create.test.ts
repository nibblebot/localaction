import { describe, expect, test } from 'bun:test';
import { creationDefaults, defaultKind, viewPlacement } from '../../src/ui/create.ts';
import { siblingCreate } from '../../src/ui/entries.ts';
import type { ViewDef } from '../../src/views/index.ts';
import { item } from '../actions/fixtures.ts';

const TODAY = '2026-12-09'; // a Wednesday

function def(partial: Partial<ViewDef>): ViewDef {
  return { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: 'position', ...partial };
}

describe('viewPlacement', () => {
  test('areas and items take rows; everything else adds to Inbox; Trash takes none', () => {
    expect(viewPlacement(def({ scope: { type: 'area', id: 'home' } }))).toEqual({
      parent_id: null,
      area_id: 'home',
    });
    expect(viewPlacement(def({ scope: { type: 'item', id: 'p1' } }))).toEqual({
      parent_id: 'p1',
      area_id: null,
    });
    for (const scope of [
      { type: 'all' },
      { type: 'inbox' },
      { type: 'person', id: 'ann' },
    ] as const) {
      expect(viewPlacement(def({ scope }))).toEqual({ parent_id: null, area_id: null });
    }
    expect(viewPlacement(def({ scope: { type: 'trash' } }))).toBeNull();
  });
});

describe('creationDefaults keep a new row inside the view it was added from', () => {
  test('unconstrained views set nothing', () => {
    expect(creationDefaults(def({}), TODAY)).toEqual({});
    expect(creationDefaults(def({ filter: { status: ['open'] } }), TODAY)).toEqual({});
  });

  test('a backlog-only view creates backlog items', () => {
    expect(creationDefaults(def({ filter: { status: ['backlog'] } }), TODAY)).toEqual({
      status: 'backlog',
    });
    expect(creationDefaults(def({ filter: { status: ['open', 'backlog'] } }), TODAY)).toEqual({});
  });

  test('date ranges get today, clamped into the range', () => {
    // Today view: up to today.
    expect(creationDefaults(def({ filter: { date: { to: 'today' } } }), TODAY).date).toBe(TODAY);
    expect(creationDefaults(def({ filter: { date: { to: 'week_end' } } }), TODAY).date).toBe(TODAY);
    expect(creationDefaults(def({ filter: { date: { from: 'today+3' } } }), TODAY).date).toBe(
      '2026-12-12',
    );
    expect(creationDefaults(def({ filter: { date: { to: '2026-12-01' } } }), TODAY).date).toBe(
      '2026-12-01',
    );
    expect(creationDefaults(def({ filter: { date: 'any' } }), TODAY).date).toBe(TODAY);
    expect(creationDefaults(def({ filter: { date: 'none' } }), TODAY)).toEqual({});
    // An empty range cannot be satisfied; leave the date alone.
    expect(
      creationDefaults(def({ filter: { date: { from: 'today+2', to: 'today' } } }), TODAY),
    ).toEqual({});
  });

  test('person views and assignee filters assign', () => {
    expect(creationDefaults(def({ scope: { type: 'person', id: 'ann' } }), TODAY)).toEqual({
      assignee_id: 'ann',
    });
    expect(creationDefaults(def({ filter: { assignee: ['bob', 'ann'] } }), TODAY)).toEqual({
      assignee_id: 'bob',
    });
    expect(creationDefaults(def({ filter: { assignee: 'any' } }), TODAY)).toEqual({});
  });
});

test('defaultKind: projects-only root views add projects', () => {
  const root = { parent_id: null, area_id: null };
  expect(defaultKind(def({ filter: { kind: ['project'] } }), root)).toBe('project');
  expect(defaultKind(def({ filter: { kind: ['project', 'task'] } }), root)).toBe('task');
  expect(defaultKind(def({}), root)).toBe('task');
  expect(
    defaultKind(def({ filter: { kind: ['project'] } }), { parent_id: 'p', area_id: null }),
  ).toBe('task');
});

test('siblingCreate: a project after a project root, else a task in the same placement', () => {
  expect(siblingCreate(item('p', 'a0', { kind: 'project', area_id: 'home' }))).toEqual({
    action: 'project.create',
    target: { parent_id: null, area_id: 'home', after: 'p' },
  });
  expect(siblingCreate(item('t', 'a0', { area_id: null }))).toEqual({
    action: 'task.create',
    target: { parent_id: null, area_id: null, after: 't' },
  });
  expect(siblingCreate(item('c', 'a0', { parent_id: 'p' }))).toEqual({
    action: 'task.create',
    target: { parent_id: 'p', area_id: null, after: 'c' },
  });
});
