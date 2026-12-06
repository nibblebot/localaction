import { describe, expect, test } from 'bun:test';
import {
  planAction,
  type CommandPlan,
  type NavigatePlan,
  type NotApplicable,
  type PlanContext,
} from '../../src/actions/index.ts';
import type { Tables } from '../../src/model/tree.ts';
import { apply, ids, item, order, tablesOf } from './fixtures.ts';

const inbox = { parent_id: null, area_id: null };

/** Inbox roots e1..e4, all at the same key (concurrent inserts), plus a deleted one among them. */
function tied(): Tables {
  return tablesOf({
    items: [
      item('e1', 'a1'),
      item('e2', 'a1'),
      item('e3', 'a1'),
      item('e4', 'a1'),
      item('gone', 'a1', { deleted_at: '2026-12-06T09:30:00.000Z' }),
    ],
  });
}

function expectCommands(plan: CommandPlan | NavigatePlan | NotApplicable): CommandPlan {
  if (!plan.ok || plan.kind !== 'commands') throw new Error(JSON.stringify(plan));
  return plan;
}

function ctx(tables: Tables): PlanContext {
  return { tables, newId: ids() };
}

describe('equal neighbour keys are re-spaced so the requested order holds', () => {
  test('reorder after a tied sibling', () => {
    const t = tied();
    const plan = expectCommands(
      planAction(ctx(t), 'reorder', { type: 'task', id: 'e4' }, { to: 'after', id: 'e1' }),
    );
    expect(plan.commands[0]).toMatchObject({ op: 'move', id: 'e4' });
    expect(plan.commands.length).toBeGreaterThan(1);
    for (const c of plan.commands) {
      expect(c).toMatchObject({ op: 'move', table: 'items', parent_id: null, area_id: null });
    }
    const moved = apply(t, plan.commands);
    expect(order(moved, inbox)).toEqual(['e1', 'e4', 'e2', 'e3']);
    // Undo restores every re-spaced key, in reverse order.
    expect(plan.undo.map((c) => c.id)).toEqual(plan.commands.map((c) => c.id).reverse());
    expect(apply(moved, plan.undo)).toEqual(t);
  });

  test('reorder up among tied siblings', () => {
    const t = tied();
    const plan = expectCommands(
      planAction(ctx(t), 'reorder', { type: 'task', id: 'e3' }, { to: 'up' }),
    );
    expect(order(apply(t, plan.commands), inbox)).toEqual(['e1', 'e3', 'e2', 'e4']);
  });

  test('create after a tied sibling', () => {
    const t = tied();
    const plan = expectCommands(
      planAction(ctx(t), 'task.create', { ...inbox, after: 'e2' }, { title: 'New' }),
    );
    expect(plan.commands[0]).toMatchObject({ op: 'put', id: 'new1' });
    expect(order(apply(t, plan.commands), inbox)).toEqual(['e1', 'e2', 'new1', 'e3', 'e4']);
    expect(plan.undo.at(-1)).toEqual({ op: 'delete', table: 'items', id: 'new1' });
  });

  test('outdent between a parent and a next sibling sharing its key', () => {
    const t = tablesOf({
      items: [item('p', 'a1'), item('q', 'a1'), item('c', 'a0', { parent_id: 'p' })],
    });
    const plan = expectCommands(planAction(ctx(t), 'outdent', { type: 'task', id: 'c' }, {}));
    expect(order(apply(t, plan.commands), inbox)).toEqual(['p', 'c', 'q']);
  });

  test('an untouched tie elsewhere in the list is left alone', () => {
    const t = tablesOf({
      items: [item('a', 'a0'), item('b', 'a0'), item('c', 'a1'), item('d', 'a2')],
    });
    const plan = expectCommands(
      planAction(ctx(t), 'reorder', { type: 'task', id: 'd' }, { to: 'before', id: 'c' }),
    );
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'd', parent_id: null, area_id: null, position: 'a0V' },
    ]);
    expect(order(apply(t, plan.commands), inbox)).toEqual(['a', 'b', 'd', 'c']);
  });
});

test('a neighbour key generateKeyBetween rejects is re-spaced too', () => {
  // 'a10' has a trailing zero digit, which fractional-indexing refuses as a bound.
  const t = tablesOf({ items: [item('f1', 'a0'), item('f2', 'a10')] });
  const plan = expectCommands(
    planAction(ctx(t), 'task.create', { ...inbox, after: 'f1' }, { title: 'Mid' }),
  );
  expect(order(apply(t, plan.commands), inbox)).toEqual(['f1', 'new1', 'f2']);
  expect(plan.commands.some((c) => c.op === 'move' && c.id === 'f2')).toBe(true);
});
