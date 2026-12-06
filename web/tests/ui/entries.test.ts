import { describe, expect, test } from 'bun:test';
import { actionEntries, offeredActions } from '../../src/ui/entries.ts';
import {
  blankForm,
  createViewCommand,
  defFromForm,
  formFromDef,
  moveViewCommands,
  patchViewCommand,
} from '../../src/ui/viewform.ts';
import type { View } from '../../src/contract.ts';
import { validateViewDef, type ViewDef } from '../../src/views/index.ts';
import { STAMP, person, tablesOf, world } from '../actions/fixtures.ts';

describe('actionEntries (row menu and palette)', () => {
  test('a root task: new row below, then registry order, reorder by direction', () => {
    const entries = actionEntries(world(), { type: 'task', id: 'i1' });
    expect(entries.map((e) => e.key)).toEqual([
      'add-below',
      'rename',
      'delete',
      'note.edit',
      'open',
      'reorder:down',
      'reorder:last',
      'date.set',
      'assignee.set',
      'complete',
      'backlog.send',
      'area.move',
      'move.under',
      'child.add',
      'convert.to_project',
    ]);
    const byKey = Object.fromEntries(entries.map((e) => [e.key, e]));
    expect(byKey['add-below']?.label).toBe('New task below');
    expect(byKey['date.set']?.label).toBe('Set date…');
    expect(byKey['move.under']?.label).toBe('Move under…');
    expect(byKey['reorder:down']?.combo).toBe('Alt+Shift+ArrowDown');
    expect(byKey.delete?.combo).toBe('Delete');
  });

  test('a project root offers a new project below', () => {
    const entries = actionEntries(world(), { type: 'project', id: 'p1' });
    expect(entries[0]).toMatchObject({ key: 'add-below', label: 'New project below' });
  });

  test('rows in Trash offer only restore (when deleted themselves)', () => {
    const t = world();
    expect(actionEntries(t, { type: 'task', id: 'c2' }).map((e) => e.key)).toEqual(['restore']);
    expect(actionEntries(t, { type: 'area', id: 'old' }).map((e) => e.key)).toEqual(['restore']);
    expect(actionEntries(t, { type: 'task', id: 'x1' })).toEqual([]);
  });

  test('assign stays offered with nobody to pick: its picker creates the person', () => {
    const t = tablesOf({ people: [person('gone', { deleted_at: STAMP })] });
    t.items = world().items;
    expect(offeredActions(t, { type: 'task', id: 'i1' })).toContain('assignee.set');
    const actions = offeredActions(t, { type: 'task', id: 'i1' });
    expect(actions.indexOf('assignee.set')).toBeLessThan(actions.indexOf('complete'));
  });
});

function view(id: string, position: string, def: ViewDef, name = id): View {
  return { id, name, position, created_at: STAMP, updated_at: STAMP, deleted_at: null, ...def };
}

describe('view editor form', () => {
  const today: ViewDef = {
    scope: { type: 'all' },
    filter: { status: ['open'], date: { to: 'today' } },
    group_by: 'area',
    sort: 'date',
  };

  test('round-trips every filter key', () => {
    const full: ViewDef = {
      scope: { type: 'person', id: 'ann' },
      filter: {
        status: ['open', 'backlog'],
        kind: ['task'],
        date: { from: 'week_start', to: 'today+7' },
        assignee: ['ann', 'bob'],
        text: 'paint',
      },
      group_by: 'date',
      sort: '-updated_at',
    };
    for (const d of [today, full]) {
      const form = formFromDef('x', d);
      expect(validateViewDef(defFromForm(form))).toEqual({ ok: true, def: d });
    }
    const keywords: ViewDef = {
      scope: { type: 'inbox' },
      filter: { date: 'none', assignee: 'any' },
      group_by: 'none',
      sort: 'title',
    };
    expect(defFromForm(formFromDef('x', keywords))).toEqual(keywords);
  });

  test('the blank form is valid; a scope without its target is not', () => {
    expect(validateViewDef(defFromForm(blankForm())).ok).toBe(true);
    const form = { ...blankForm(), scopeType: 'area' as const };
    const result = validateViewDef(defFromForm(form));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(['scope.id']);
  });

  test('bad date expressions are reported at their bound', () => {
    const form = { ...blankForm(), dateMode: 'range' as const, dateFrom: 'someday' };
    const result = validateViewDef(defFromForm(form));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.path)).toEqual(['filter.date.from']);
  });

  test('patch carries only what changed', () => {
    const v = view('today', 'a1', today, 'Today');
    expect(patchViewCommand(v, 'Today', today)).toBeNull();
    // Filter key order does not count as a change.
    expect(
      patchViewCommand(v, 'Today', {
        ...today,
        filter: { date: { to: 'today' }, status: ['open'] },
      }),
    ).toBeNull();
    expect(patchViewCommand(v, 'Now', { ...today, sort: '-date' })).toEqual({
      op: 'patch',
      table: 'views',
      id: 'today',
      values: { name: 'Now', sort: '-date' },
    });
  });

  test('create appends after the existing views', () => {
    const t = world();
    t.views.a = view('a', 'a0', today);
    t.views.b = view('b', 'a1', today);
    const command = createViewCommand(t, 'n', 'New', today);
    expect(command).toMatchObject({ op: 'put', table: 'views', id: 'n' });
    if (command.op !== 'put') throw new Error('expected put');
    expect(command.values.position).toBe('a2');
    expect(command.values.scope).toEqual({ type: 'all' });
  });

  test('moving a view swaps it with its live neighbour', () => {
    const t = world();
    t.views.a = view('a', 'a0', today);
    t.views.gone = view('gone', 'a1', today);
    t.views.gone.deleted_at = STAMP;
    t.views.b = view('b', 'a2', today);
    expect(moveViewCommands(t, 'a', 'up')).toBeNull();
    expect(moveViewCommands(t, 'b', 'down')).toBeNull();
    const down = moveViewCommands(t, 'a', 'down');
    expect(down).toHaveLength(1);
    const position = down?.[0]?.op === 'move' ? down[0].position : undefined;
    expect(position !== undefined && position > 'a2').toBe(true);
  });
});
