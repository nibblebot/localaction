import { describe, expect, test } from 'bun:test';
import {
  areaNestTargets,
  checkAction,
  planAction,
  type ActionId,
  type ArgsOf,
  type CommandPlan,
  type EntityRef,
  type NotApplicable,
  type PlanOf,
  type TargetOf,
} from '../../src/actions/index.ts';
import { subAreas, type Tables } from '../../src/model/tree.ts';
import { applyCommand } from '../../src/sync/index.ts';
import { apply, area, ids, STAMP, tablesOf } from './fixtures.ts';

const areaRef = (id: string): EntityRef => ({ type: 'area', id });

function commands<A extends ActionId>(
  t: Tables,
  id: A,
  target: TargetOf<A>,
  args: ArgsOf<A>,
): CommandPlan {
  const plan: PlanOf<A> | NotApplicable = planAction({ tables: t, newId: ids() }, id, target, args);
  if (!plan.ok || plan.kind !== 'commands') throw new Error(`${id}: ${JSON.stringify(plan)}`);
  return plan;
}

const reason = <A extends ActionId>(t: Tables, id: A, target: TargetOf<A>, args: ArgsOf<A>) =>
  planAction({ tables: t, newId: ids() }, id, target, args);

/** The optimistic client's view of applying commands, for cross-checking plan outcomes. */
function applyAll(t: Tables, cmds: CommandPlan['commands']): Tables {
  return cmds.reduce((acc, c) => applyCommand(acc, c, STAMP), t);
}

// top (a0) > s1 (a0), s2 (a1); other (a1); empty (a2); gone (a3, deleted); trashed-parent area.
function world(): Tables {
  return tablesOf({
    areas: [
      area('top', 'a0'),
      area('other', 'a1'),
      area('empty', 'a2'),
      area('gone', 'a3', { deleted_at: STAMP }),
      area('s1', 'a0', { parent_id: 'top' }),
      area('s2', 'a1', { parent_id: 'top' }),
      area('gs', 'a0', { parent_id: 'gone' }),
    ],
  });
}

describe('area.create under a parent', () => {
  test('a sub-area is appended among the parent’s live sub-areas and names parent_id', () => {
    const t = world();
    const plan = commands(t, 'area.create', { parent_id: 'top' }, { name: 'S3' });
    expect(plan.commands).toEqual([
      {
        op: 'put',
        table: 'areas',
        id: 'new1',
        values: { name: 'S3', position: 'a2', parent_id: 'top' },
      },
    ]);
    expect(plan.undo).toEqual([{ op: 'delete', table: 'areas', id: 'new1' }]);
    expect(applyAll(t, plan.commands).areas.new1?.parent_id).toBe('top');
  });

  test('after is a sibling within that parent', () => {
    const t = world();
    const plan = commands(t, 'area.create', { parent_id: 'top', after: 's1' }, { name: 'Mid' });
    const next = applyAll(t, plan.commands);
    expect(subAreas(next.areas, 'top').map((a) => a.id)).toEqual(['s1', 'new1', 's2']);
    expect(reason(t, 'area.create', { parent_id: 'top', after: 'other' }, { name: 'x' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
    expect(reason(t, 'area.create', { after: 's1' }, { name: 'x' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
  });

  test('a null parent_id is a top-level area, with no parent_id in the put', () => {
    const plan = commands(world(), 'area.create', { parent_id: null }, { name: 'Top' });
    expect(plan.commands).toEqual([
      { op: 'put', table: 'areas', id: 'new1', values: { name: 'Top', position: 'a3' } },
    ]);
  });

  test('missing, Trash, and sub-area parents are not applicable', () => {
    const t = world();
    const check = (parent_id: string) => checkAction(t, 'area.create', { parent_id });
    expect(check('nope')).toEqual({ ok: false, reason: 'target_missing' });
    expect(check('gone')).toEqual({ ok: false, reason: 'target_in_trash' });
    expect(check('gs')).toEqual({ ok: false, reason: 'target_in_trash' });
    expect(check('s1')).toEqual({ ok: false, reason: 'too_deep' });
    expect(check('top')).toEqual({ ok: true });
    expect(reason(t, 'area.create', { parent_id: 's1' }, { name: 'x' })).toEqual({
      ok: false,
      reason: 'too_deep',
    });
  });
});

describe('reorder among sibling areas', () => {
  test('a sub-area reorders among its parent’s sub-areas only', () => {
    const t = world();
    const plan = commands(t, 'reorder', areaRef('s2'), { to: 'first' });
    expect(plan.commands).toEqual([{ op: 'move', table: 'areas', id: 's2', position: 'Zz' }]);
    expect(plan.undo).toEqual([{ op: 'move', table: 'areas', id: 's2', position: 'a1' }]);
    expect(subAreas(applyAll(t, plan.commands).areas, 'top').map((a) => a.id)).toEqual([
      's2',
      's1',
    ]);
  });

  test('a top-level area ignores sub-areas as neighbours', () => {
    const t = world();
    const down = commands(t, 'reorder', areaRef('top'), { to: 'down' });
    const next = applyAll(t, down.commands);
    expect(next.areas.top!.position > next.areas.other!.position).toBe(true);
    expect(next.areas.top?.parent_id).toBeNull();
    expect(reason(t, 'reorder', areaRef('other'), { to: 'before', id: 's1' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
  });

  test('an only child has no siblings to reorder among', () => {
    const t = tablesOf({ areas: [area('p', 'a0'), area('only', 'a0', { parent_id: 'p' })] });
    expect(checkAction(t, 'reorder', areaRef('only'))).toEqual({
      ok: false,
      reason: 'no_siblings',
    });
    expect(checkAction(t, 'reorder', areaRef('p'))).toEqual({ ok: false, reason: 'no_siblings' });
  });
});

describe('area.nest', () => {
  test('nests a top-level area at the end of the parent’s live sub-areas; undo restores it', () => {
    const t = world();
    const plan = commands(t, 'area.nest', areaRef('other'), { parent_id: 'top' });
    expect(plan.commands).toEqual([
      { op: 'move', table: 'areas', id: 'other', parent_id: 'top', position: 'a2' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'areas', id: 'other', parent_id: null, position: 'a1' },
    ]);
    const nested = apply(t, plan.commands);
    expect(subAreas(nested.areas, 'top').map((a) => a.id)).toEqual(['s1', 's2', 'other']);
    expect(apply(nested, plan.undo)).toEqual(t);
    // The optimistic apply agrees with the plan.
    expect(applyAll(t, plan.commands).areas.other).toMatchObject({
      parent_id: 'top',
      position: 'a2',
    });
  });

  test('a sub-area moves to the top level, after the last live top-level area', () => {
    const t = world();
    const plan = commands(t, 'area.nest', areaRef('s1'), { parent_id: null });
    expect(plan.commands).toEqual([
      { op: 'move', table: 'areas', id: 's1', parent_id: null, position: 'a3' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'areas', id: 's1', parent_id: 'top', position: 'a0' },
    ]);
    const next = apply(t, plan.commands);
    expect(next.areas.s1?.parent_id).toBeNull();
    expect(apply(next, plan.undo)).toEqual(t);
  });

  test('a sub-area moves under a different top-level area', () => {
    const t = world();
    const plan = commands(t, 'area.nest', areaRef('s1'), { parent_id: 'other' });
    expect(apply(t, plan.commands).areas.s1).toMatchObject({ parent_id: 'other', position: 'a0' });
    expect(apply(apply(t, plan.commands), plan.undo)).toEqual(t);
  });

  test('re-spaces siblings when the end of the parent leaves no key', () => {
    const t = tablesOf({
      areas: [
        area('p', 'a0'),
        area('x', 'a1'),
        area('k1', 'a0', { parent_id: 'p' }),
        area('k2', 'a0', { parent_id: 'p' }),
      ],
    });
    const plan = commands(t, 'area.nest', areaRef('x'), { parent_id: 'p' });
    const next = apply(t, plan.commands);
    expect(subAreas(next.areas, 'p').map((a) => a.id)).toEqual(['k1', 'k2', 'x']);
    expect(apply(next, plan.undo)).toEqual(t);
  });

  test('the same parent is no_change', () => {
    const t = world();
    expect(reason(t, 'area.nest', areaRef('s1'), { parent_id: 'top' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(reason(t, 'area.nest', areaRef('other'), { parent_id: null })).toEqual({
      ok: false,
      reason: 'no_change',
    });
  });

  test('too_deep: under a sub-area, itself, or an area that has live sub-areas', () => {
    const t = world();
    const tooDeep = { ok: false, reason: 'too_deep' } as const;
    expect(reason(t, 'area.nest', areaRef('other'), { parent_id: 's1' })).toEqual(tooDeep);
    expect(reason(t, 'area.nest', areaRef('other'), { parent_id: 'other' })).toEqual(tooDeep);
    expect(reason(t, 'area.nest', areaRef('top'), { parent_id: 'other' })).toEqual(tooDeep);
    expect(checkAction(t, 'area.nest', areaRef('top'))).toEqual(tooDeep);
    // A deleted sub-area does not pin its parent.
    const unpinned = apply(t, [
      { op: 'delete', table: 'areas', id: 's1' },
      { op: 'delete', table: 'areas', id: 's2' },
    ]);
    expect(checkAction(unpinned, 'area.nest', areaRef('top'))).toEqual({ ok: true });
    expect(
      commands(unpinned, 'area.nest', areaRef('top'), { parent_id: 'other' }).commands,
    ).toHaveLength(1);
  });

  test('missing and Trash targets', () => {
    const t = world();
    expect(reason(t, 'area.nest', areaRef('other'), { parent_id: 'nope' })).toEqual({
      ok: false,
      reason: 'target_missing',
    });
    expect(reason(t, 'area.nest', areaRef('other'), { parent_id: 'gone' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(reason(t, 'area.nest', areaRef('gone'), { parent_id: 'top' })).toEqual({
      ok: false,
      reason: 'in_trash',
    });
    expect(reason(t, 'area.nest', areaRef('gs'), { parent_id: 'top' })).toEqual({
      ok: false,
      reason: 'in_trash',
    });
    expect(reason(t, 'area.nest', areaRef('nope'), { parent_id: 'top' })).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  test('without arguments: applies when a destination exists, else no_target', () => {
    expect(checkAction(world(), 'area.nest', areaRef('other'))).toEqual({ ok: true });
    expect(checkAction(world(), 'area.nest', areaRef('s1'))).toEqual({ ok: true });
    const lone = tablesOf({ areas: [area('a', 'a0')] });
    expect(checkAction(lone, 'area.nest', areaRef('a'))).toEqual({
      ok: false,
      reason: 'no_target',
    });
  });
});

describe('areaNestTargets', () => {
  test('live top-level areas except itself and its current parent', () => {
    const t = world();
    expect(areaNestTargets(t, 'other').map((a) => a.id)).toEqual(['top', 'empty']);
    expect(areaNestTargets(t, 's1').map((a) => a.id)).toEqual(['other', 'empty']);
  });

  test('empty for an area with live sub-areas, a Trash area, or an unknown id', () => {
    const t = world();
    expect(areaNestTargets(t, 'top')).toEqual([]);
    expect(areaNestTargets(t, 'gone')).toEqual([]);
    expect(areaNestTargets(t, 'gs')).toEqual([]);
    expect(areaNestTargets(t, 'nope')).toEqual([]);
  });
});
