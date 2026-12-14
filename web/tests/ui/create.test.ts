import { describe, expect, test } from 'bun:test';
import {
  creationDefaults,
  quickAddCreate,
  viewPlacement,
  type QuickAddCodes,
} from '../../src/ui/create.ts';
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

  test('a view of done items alone takes none: a new row starts open and would not show', () => {
    expect(viewPlacement(def({ filter: { status: ['done'] } }))).toBeNull();
    expect(
      viewPlacement(def({ scope: { type: 'area', id: 'home' }, filter: { status: ['done'] } })),
    ).toBeNull();
    expect(viewPlacement(def({ filter: { status: ['open', 'done'] } }))).toEqual({
      parent_id: null,
      area_id: null,
    });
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

test('siblingCreate: a task in the same placement, right after the row', () => {
  expect(siblingCreate(item('p', 'a0', { area_id: 'home' }))).toEqual({
    action: 'task.create',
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

describe('quickAddCreate merges typed codes with the view they were typed in', () => {
  const codes = (partial: Partial<QuickAddCodes> = {}): QuickAddCodes => ({
    ok: true,
    title: 'Buy milk',
    ...partial,
  });
  const INBOX = { parent_id: null, area_id: null };
  const HOME = { parent_id: null, area_id: 'home' };

  test('without codes: where and with what the view adds rows', () => {
    expect(quickAddCreate(codes(), def({ scope: { type: 'area', id: 'home' } }), TODAY)).toEqual({
      action: 'task.create',
      target: HOME,
      args: { title: 'Buy milk' },
    });
    expect(
      quickAddCreate(
        codes(),
        def({ scope: { type: 'item', id: 'p1' }, filter: { status: ['backlog'] } }),
        TODAY,
      ),
    ).toEqual({
      action: 'task.create',
      target: { parent_id: 'p1', area_id: null },
      args: { title: 'Buy milk', status: 'backlog' },
    });
  });

  test('quick add (no view) adds to Inbox with no defaults', () => {
    expect(quickAddCreate(codes(), null, TODAY)).toEqual({
      action: 'task.create',
      target: INBOX,
      args: { title: 'Buy milk' },
    });
  });

  test('a view that takes no rows (Trash) adds to Inbox and lends no defaults', () => {
    const trash = def({ scope: { type: 'trash' }, filter: { status: ['backlog'] } });
    expect(quickAddCreate(codes(), trash, TODAY)).toEqual({
      action: 'task.create',
      target: INBOX,
      args: { title: 'Buy milk' },
    });
  });

  test('an area code places the row at that area’s root', () => {
    expect(quickAddCreate(codes({ area: 'home' }), null, TODAY).target).toEqual(HOME);
    expect(
      quickAddCreate(codes({ area: 'home' }), def({ scope: { type: 'item', id: 'p1' } }), TODAY)
        .target,
    ).toEqual(HOME);
    expect(
      quickAddCreate(codes({ area: 'home' }), def({ scope: { type: 'trash' } }), TODAY).target,
    ).toEqual(HOME);
  });

  test('+inbox places the row in Inbox, even from an area or item view', () => {
    for (const scope of [
      { type: 'area', id: 'home' },
      { type: 'item', id: 'p1' },
    ] as const) {
      expect(quickAddCreate(codes({ area: null }), def({ scope }), TODAY).target).toEqual(INBOX);
    }
  });

  test('an area code keeps the view’s status, date, and assignee defaults', () => {
    const today = def({ filter: { status: ['backlog'], date: { to: 'today' } } });
    expect(quickAddCreate(codes({ area: 'home' }), today, TODAY)).toEqual({
      action: 'task.create',
      target: HOME,
      args: { title: 'Buy milk', status: 'backlog', date: TODAY },
    });
    const ann = def({ scope: { type: 'person', id: 'ann' } });
    expect(quickAddCreate(codes({ area: 'home' }), ann, TODAY).args).toEqual({
      title: 'Buy milk',
      assignee_id: 'ann',
    });
    expect(quickAddCreate(codes({ area: null }), ann, TODAY).args).toEqual({
      title: 'Buy milk',
      assignee_id: 'ann',
    });
  });

  test('@person overrides the assignee default; @none drops it', () => {
    const ann = def({ scope: { type: 'person', id: 'ann' } });
    expect(quickAddCreate(codes({ assignee: 'bob' }), ann, TODAY).args).toEqual({
      title: 'Buy milk',
      assignee_id: 'bob',
    });
    expect(quickAddCreate(codes({ assignee: null }), ann, TODAY).args).toEqual({
      title: 'Buy milk',
    });
    expect(quickAddCreate(codes({ assignee: 'bob' }), null, TODAY).args).toEqual({
      title: 'Buy milk',
      assignee_id: 'bob',
    });
    expect(quickAddCreate(codes({ assignee: null }), null, TODAY).args).toEqual({
      title: 'Buy milk',
    });
  });

  test('!date overrides the date default', () => {
    const todayView = def({ filter: { date: { to: 'today' } } });
    expect(quickAddCreate(codes({ date: '2026-12-24' }), todayView, TODAY).args).toEqual({
      title: 'Buy milk',
      date: '2026-12-24',
    });
    expect(quickAddCreate(codes({ date: '2026-12-10' }), null, TODAY).args).toEqual({
      title: 'Buy milk',
      date: '2026-12-10',
    });
  });

  test('every code at once: codes win, the rest of the defaults stay', () => {
    const view = def({
      scope: { type: 'person', id: 'ann' },
      filter: { status: ['backlog'], date: 'any' },
    });
    expect(
      quickAddCreate(codes({ area: 'home', assignee: 'bob', date: '2026-12-24' }), view, TODAY),
    ).toEqual({
      action: 'task.create',
      target: HOME,
      args: { title: 'Buy milk', status: 'backlog', assignee_id: 'bob', date: '2026-12-24' },
    });
  });
});
