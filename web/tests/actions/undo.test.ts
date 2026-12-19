import { describe, expect, test } from 'bun:test';
import {
  applicableActions,
  clearUndo,
  createUndoStack,
  invertCommands,
  peekUndo,
  planAction,
  popUndo,
  pushUndo,
  type ArgsOf,
  type EntityActionId,
  type EntityRef,
  type UndoEntry,
} from '../../src/actions/index.ts';
import type { Tables } from '../../src/model/tree.ts';
import { apply, ids, world } from './fixtures.ts';

/** One representative argument set per entity action. */
const SAMPLE_ARGS: { [A in EntityActionId]: ArgsOf<A> } = {
  rename: { text: 'Renamed' },
  delete: {},
  restore: {},
  'note.edit': { body: 'Note' },
  open: {},
  reorder: { to: 'first' },
  'color.set': { color: 'pink' },
  'icon.set': { icon: 'star' },
  'avatar.set': { avatar: 'data:image/png;base64,iVBORw0KGgo=' },
  'avatar.clear': {},
  'date.set': { date: '2027-01-04' },
  'date.clear': {},
  'assignee.set': { assignee_id: 'ann' },
  'assignee.clear': {},
  complete: {},
  reopen: {},
  'backlog.send': {},
  'backlog.restore': {},
  'area.move': { area_id: 'work' },
  'area.nest': { parent_id: 'work' },
  indent: {},
  outdent: {},
  'move.under': { parent_id: 'i1' },
  'child.add': { title: 'Child' },
};

function refs(t: Tables): EntityRef[] {
  return [
    ...Object.keys(t.areas).map((id): EntityRef => ({ type: 'area', id })),
    ...Object.values(t.items).map((i): EntityRef => ({ type: 'task', id: i.id })),
    ...Object.keys(t.people).map((id): EntityRef => ({ type: 'person', id })),
  ];
}

test('every applicable action on every row is undone by its plan', () => {
  const t = world();
  let checked = 0;
  for (const ref of refs(t)) {
    for (const id of applicableActions(t, ref)) {
      const plan = planAction({ tables: t, newId: ids() }, id, ref, SAMPLE_ARGS[id]);
      if (!plan.ok || plan.kind !== 'commands') continue;
      const undone = apply(apply(t, plan.commands), plan.undo);
      // A created row cannot be un-created, only deleted.
      for (const c of plan.commands) {
        if (c.op !== 'put') continue;
        expect(undone[c.table][c.id]?.deleted_at).not.toBeNull();
        delete undone[c.table][c.id];
      }
      expect({ id, ref, tables: undone }).toEqual({ id, ref, tables: t });
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(60);
});

test('invertCommands reverses order and restores previous values', () => {
  const t = world();
  expect(
    invertCommands(t, [
      { op: 'patch', table: 'items', id: 'i2', values: { status: 'done', title: 'x' } },
      { op: 'move', table: 'areas', id: 'work', position: 'Zz' },
      { op: 'put', table: 'people', id: 'cy', values: { name: 'Cy' } },
    ]),
  ).toEqual([
    { op: 'delete', table: 'people', id: 'cy' },
    { op: 'move', table: 'areas', id: 'work', position: 'a1' },
    { op: 'patch', table: 'items', id: 'i2', values: { status: 'backlog', title: 'i2' } },
  ]);
  expect(() =>
    invertCommands(t, [{ op: 'patch', table: 'items', id: 'nope', values: { title: 'x' } }]),
  ).toThrow();
});

describe('undo stack', () => {
  const entry = (label: string): UndoEntry => ({
    label,
    commands: [{ op: 'restore', table: 'items', id: label }],
  });

  test('pops in LIFO order', () => {
    let stack = createUndoStack();
    stack = pushUndo(stack, entry('a'));
    stack = pushUndo(stack, entry('b'));
    expect(peekUndo(stack)?.label).toBe('b');
    const first = popUndo(stack);
    expect(first.entry?.label).toBe('b');
    const second = popUndo(first.stack);
    expect(second.entry?.label).toBe('a');
    const empty = popUndo(second.stack);
    expect(empty.entry).toBeUndefined();
    expect(empty.stack.entries).toEqual([]);
  });

  test('drops the oldest entries beyond the limit', () => {
    let stack = createUndoStack(2);
    for (const label of ['a', 'b', 'c']) stack = pushUndo(stack, entry(label));
    expect(stack.entries.map((e) => e.label)).toEqual(['b', 'c']);
  });

  test('is immutable', () => {
    const base = pushUndo(createUndoStack(), entry('a'));
    const pushed = pushUndo(base, entry('b'));
    popUndo(pushed);
    expect(base.entries.map((e) => e.label)).toEqual(['a']);
    expect(pushed.entries.map((e) => e.label)).toEqual(['a', 'b']);
  });

  test('clear keeps the limit', () => {
    const cleared = clearUndo(pushUndo(createUndoStack(5), entry('a')));
    expect(cleared).toEqual({ limit: 5, entries: [] });
  });

  test('rejects a limit that is not a positive integer', () => {
    expect(() => createUndoStack(0)).toThrow(RangeError);
    expect(() => createUndoStack(1.5)).toThrow(RangeError);
  });
});
