import { describe, expect, test } from 'bun:test';
import {
  planAction,
  type ActionId,
  type ArgsOf,
  type CommandPlan,
  type EntityActionId,
  type EntityRef,
  type NotApplicable,
  type PlanContext,
  type PlanOf,
  type TargetOf,
} from '../../src/actions/index.ts';
import type { TableName, Values } from '../../src/contract.ts';
import { isItemInTrash, type Tables } from '../../src/model/tree.ts';
import { apply, areaOrder, ids, order, world } from './fixtures.ts';

function ctx(tables: Tables = world()): PlanContext {
  return { tables, newId: ids() };
}

/** Plans an action that must produce commands. */
function commands<A extends ActionId>(
  c: PlanContext,
  id: A,
  target: TargetOf<A>,
  args: ArgsOf<A>,
): CommandPlan {
  const plan: PlanOf<A> | NotApplicable = planAction(c, id, target, args);
  if (!plan.ok || plan.kind !== 'commands') throw new Error(`${id}: ${JSON.stringify(plan)}`);
  return plan;
}

const task = (id: string): EntityRef => ({ type: 'task', id });
const areaRef = (id: string): EntityRef => ({ type: 'area', id });
const personRef = (id: string): EntityRef => ({ type: 'person', id });

describe('patch actions undo only the changed columns', () => {
  const cases: [EntityActionId, EntityRef, object, TableName, Values, Values][] = [
    ['rename', task('i1'), { text: 'Buy paint' }, 'items', { title: 'Buy paint' }, { title: 'i1' }],
    ['rename', areaRef('home'), { text: 'House' }, 'areas', { name: 'House' }, { name: 'home' }],
    ['rename', personRef('ann'), { text: 'Ann' }, 'people', { name: 'Ann' }, { name: 'ann' }],
    ['note.edit', task('p1'), { body: 'Plan' }, 'items', { body: 'Plan' }, { body: '' }],
    ['note.edit', areaRef('work'), { body: 'Desk' }, 'areas', { body: 'Desk' }, { body: '' }],
    [
      'color.set',
      areaRef('home'),
      { color: 'green' },
      'areas',
      { color: 'green' },
      { color: 'blue' },
    ],
    ['color.set', areaRef('home'), { color: null }, 'areas', { color: null }, { color: 'blue' }],
    ['icon.set', areaRef('home'), { icon: 'house' }, 'areas', { icon: 'house' }, { icon: null }],
    ['icon.set', areaRef('work'), { icon: null }, 'areas', { icon: null }, { icon: 'code' }],
    [
      'date.set',
      task('i1'),
      { date: '2026-12-25' },
      'items',
      { date: '2026-12-25' },
      { date: null },
    ],
    ['date.clear', task('i2'), {}, 'items', { date: null }, { date: '2026-12-24' }],
    [
      'assignee.set',
      task('i1'),
      { assignee_id: 'ann' },
      'items',
      { assignee_id: 'ann' },
      { assignee_id: null },
    ],
    ['assignee.clear', task('i2'), {}, 'items', { assignee_id: null }, { assignee_id: 'ann' }],
    ['complete', task('i2'), {}, 'items', { status: 'done' }, { status: 'backlog' }],
    ['reopen', task('t1'), {}, 'items', { status: 'open' }, { status: 'done' }],
    ['backlog.send', task('i1'), {}, 'items', { status: 'backlog' }, { status: 'open' }],
    ['backlog.restore', task('i2'), {}, 'items', { status: 'open' }, { status: 'backlog' }],
  ];
  for (const [id, ref, args, table, values, previous] of cases) {
    test(`${id} ${ref.id} ${JSON.stringify(args)}`, () => {
      const plan = commands(ctx(), id, ref, args as ArgsOf<typeof id>);
      expect(plan.commands).toEqual([{ op: 'patch', table, id: ref.id, values }]);
      expect(plan.undo).toEqual([{ op: 'patch', table, id: ref.id, values: previous }]);
    });
  }

  test('a patch that changes nothing does not apply', () => {
    expect(planAction(ctx(), 'color.set', areaRef('home'), { color: 'blue' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
  });
});

describe('avatar.set and avatar.clear', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
  const withPhoto = (): Tables => {
    const t = world();
    t.people.ann = { ...t.people.ann!, avatar: PNG };
    return t;
  };

  test('setting a photo patches it; undo puts the previous one back', () => {
    const replace = commands(ctx(withPhoto()), 'avatar.set', personRef('ann'), { avatar: JPEG });
    expect(replace.commands).toEqual([
      { op: 'patch', table: 'people', id: 'ann', values: { avatar: JPEG } },
    ]);
    expect(replace.undo).toEqual([
      { op: 'patch', table: 'people', id: 'ann', values: { avatar: PNG } },
    ]);
    const first = commands(ctx(), 'avatar.set', personRef('ann'), { avatar: PNG });
    expect(first.undo).toEqual([
      { op: 'patch', table: 'people', id: 'ann', values: { avatar: null } },
    ]);
  });

  test('removing a photo patches null; undo restores it', () => {
    const plan = commands(ctx(withPhoto()), 'avatar.clear', personRef('ann'), {});
    expect(plan.commands).toEqual([
      { op: 'patch', table: 'people', id: 'ann', values: { avatar: null } },
    ]);
    expect(plan.undo).toEqual([
      { op: 'patch', table: 'people', id: 'ann', values: { avatar: PNG } },
    ]);
  });

  test('refuses what the server would reject or what changes nothing', () => {
    for (const avatar of ['', 'https://example.com/a.png', 'data:image/gif;base64,R0lGOD==']) {
      expect(planAction(ctx(), 'avatar.set', personRef('ann'), { avatar })).toEqual({
        ok: false,
        reason: 'invalid_value',
      });
    }
    expect(
      planAction(ctx(), 'avatar.set', personRef('ann'), {
        avatar: `data:image/jpeg;base64,${'A'.repeat(65_536)}`,
      }),
    ).toEqual({ ok: false, reason: 'invalid_value' });
    expect(planAction(ctx(withPhoto()), 'avatar.set', personRef('ann'), { avatar: PNG })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(planAction(ctx(), 'avatar.clear', personRef('ann'), {})).toEqual({
      ok: false,
      reason: 'unset',
    });
    expect(planAction(ctx(), 'avatar.set', areaRef('home'), { avatar: PNG })).toEqual({
      ok: false,
      reason: 'wrong_type',
    });
    expect(planAction(ctx(), 'avatar.set', personRef('bob'), { avatar: PNG })).toEqual({
      ok: false,
      reason: 'in_trash',
    });
  });
});

describe('delete and restore', () => {
  test('deleting an area sends its contents to Trash; undo brings them back', () => {
    const t = world();
    const plan = commands(ctx(t), 'delete', areaRef('home'), {});
    expect(plan.commands).toEqual([{ op: 'delete', table: 'areas', id: 'home' }]);
    expect(plan.undo).toEqual([{ op: 'restore', table: 'areas', id: 'home' }]);
    const deleted = apply(t, plan.commands);
    const c1 = deleted.items.c1;
    expect(c1 && isItemInTrash(deleted, c1)).toBe(true);
    const undone = apply(deleted, plan.undo);
    expect(undone).toEqual(t);
  });

  test('restoring a deleted area, item, and person', () => {
    expect(commands(ctx(), 'restore', areaRef('old'), {})).toMatchObject({
      commands: [{ op: 'restore', table: 'areas', id: 'old' }],
      undo: [{ op: 'delete', table: 'areas', id: 'old' }],
    });
    expect(commands(ctx(), 'restore', task('c2'), {})).toMatchObject({
      commands: [{ op: 'restore', table: 'items', id: 'c2' }],
      undo: [{ op: 'delete', table: 'items', id: 'c2' }],
    });
    expect(commands(ctx(), 'restore', personRef('bob'), {})).toMatchObject({
      commands: [{ op: 'restore', table: 'people', id: 'bob' }],
      undo: [{ op: 'delete', table: 'people', id: 'bob' }],
    });
  });

  test('deleting a person', () => {
    expect(commands(ctx(), 'delete', personRef('ann'), {})).toMatchObject({
      commands: [{ op: 'delete', table: 'people', id: 'ann' }],
      undo: [{ op: 'restore', table: 'people', id: 'ann' }],
    });
  });
});

test('open navigates without commands', () => {
  expect(planAction(ctx(), 'open', task('p1'), {})).toEqual({
    ok: true,
    kind: 'navigate',
    target: { type: 'task', id: 'p1' },
  });
  expect(planAction(ctx(), 'open', personRef('ann'), {})).toEqual({
    ok: true,
    kind: 'navigate',
    target: { type: 'person', id: 'ann' },
  });
});

describe('creates', () => {
  test('area.create appends after the last live area, or after a given one', () => {
    const t = world();
    const last = commands(ctx(t), 'area.create', {}, { name: 'Garden', color: 'green' });
    expect(last.commands).toEqual([
      {
        op: 'put',
        table: 'areas',
        id: 'new1',
        values: { name: 'Garden', position: 'a2', color: 'green' },
      },
    ]);
    expect(last.undo).toEqual([{ op: 'delete', table: 'areas', id: 'new1' }]);
    expect(areaOrder(apply(t, last.commands))).toEqual(['home', 'work', 'new1']);

    const after = commands(ctx(t), 'area.create', { after: 'home' }, { name: 'Garden' });
    expect(areaOrder(apply(t, after.commands))).toEqual(['home', 'new1', 'work']);
  });

  test('task.create with optional columns', () => {
    const plan = commands(
      ctx(),
      'task.create',
      { parent_id: null, area_id: 'work' },
      { title: 'Launch', status: 'backlog', date: '2026-12-31', assignee_id: 'ann', body: 'Go' },
    );
    expect(plan.commands).toEqual([
      {
        op: 'put',
        table: 'items',
        id: 'new1',
        values: {
          title: 'Launch',
          parent_id: null,
          area_id: 'work',
          position: 'a1',
          body: 'Go',
          status: 'backlog',
          date: '2026-12-31',
          assignee_id: 'ann',
        },
      },
    ]);
    expect(plan.undo).toEqual([{ op: 'delete', table: 'items', id: 'new1' }]);
  });

  test('task.create in Inbox appends at the end', () => {
    const t = world();
    const plan = commands(
      ctx(t),
      'task.create',
      { parent_id: null, area_id: null },
      { title: 'Milk' },
    );
    expect(plan.commands).toEqual([
      {
        op: 'put',
        table: 'items',
        id: 'new1',
        values: { title: 'Milk', parent_id: null, area_id: null, position: 'a2' },
      },
    ]);
    expect(order(apply(t, plan.commands), { parent_id: null, area_id: null })).toEqual([
      'i1',
      'i2',
      'new1',
    ]);
  });

  test('task.create after a sibling lands right after it, skipping deleted siblings', () => {
    const t = world();
    const placement = { parent_id: 'p1', area_id: null };
    const plan = commands(ctx(t), 'task.create', { ...placement, after: 'c1' }, { title: 'Prime' });
    expect(order(apply(t, plan.commands), placement)).toEqual(['c1', 'new1', 'c3']);
    const end = commands(ctx(t), 'task.create', { ...placement, after: 'c3' }, { title: 'Paint' });
    expect(order(apply(t, end.commands), placement)).toEqual(['c1', 'c3', 'new1']);
  });

  test('task.create rejects a malformed date or an unavailable assignee', () => {
    const inbox = { parent_id: null, area_id: null };
    expect(planAction(ctx(), 'task.create', inbox, { title: 'x', date: '2026-13-01' })).toEqual({
      ok: false,
      reason: 'invalid_value',
    });
    expect(planAction(ctx(), 'task.create', inbox, { title: 'x', assignee_id: 'bob' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
  });

  test('person.create', () => {
    expect(commands(ctx(), 'person.create', null, { name: 'Cy' })).toMatchObject({
      commands: [{ op: 'put', table: 'people', id: 'new1', values: { name: 'Cy' } }],
      undo: [{ op: 'delete', table: 'people', id: 'new1' }],
    });
  });

  test('child.add appends a task under the item, or after a given child', () => {
    const t = world();
    const plan = commands(ctx(t), 'child.add', task('c1'), { title: 'Sand' });
    expect(plan.commands).toEqual([
      {
        op: 'put',
        table: 'items',
        id: 'new1',
        values: { title: 'Sand', parent_id: 'c1', area_id: null, position: 'a0' },
      },
    ]);
    expect(plan.undo).toEqual([{ op: 'delete', table: 'items', id: 'new1' }]);

    const after = commands(ctx(t), 'child.add', task('p1'), { title: 'Tape', after: 'c1' });
    expect(order(apply(t, after.commands), { parent_id: 'p1', area_id: null })).toEqual([
      'c1',
      'new1',
      'c3',
    ]);
    expect(planAction(ctx(t), 'child.add', task('p1'), { title: 'x', after: 'g1' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
  });
});

describe('moves', () => {
  test('area.move to Inbox appends after the Inbox roots; undo moves it back', () => {
    const t = world();
    const plan = commands(ctx(t), 'area.move', task('p1'), { area_id: null });
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'p1', parent_id: null, area_id: null, position: 'a2' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'items', id: 'p1', parent_id: null, area_id: 'home', position: 'a0' },
    ]);
    const moved = apply(t, plan.commands);
    expect(order(moved, { parent_id: null, area_id: null })).toEqual(['i1', 'i2', 'p1']);
    expect(order(moved, { parent_id: null, area_id: 'home' })).toEqual(['t1']);
    expect(apply(moved, plan.undo)).toEqual(t);
  });

  test('area.move of a root task into another area', () => {
    const t = world();
    const plan = commands(ctx(t), 'area.move', task('t1'), { area_id: 'work' });
    expect(order(apply(t, plan.commands), { parent_id: null, area_id: 'work' })).toEqual([
      'p2',
      't1',
    ]);
  });

  test('indent moves under the previous live sibling, as its last child', () => {
    const t = world();
    const plan = commands(ctx(t), 'indent', task('c3'), {});
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'c3', parent_id: 'c1', area_id: null, position: 'a0' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'items', id: 'c3', parent_id: 'p1', area_id: null, position: 'a2' },
    ]);
    const moved = apply(t, plan.commands);
    expect(order(moved, { parent_id: 'p1', area_id: null })).toEqual(['c1']);
    expect(order(moved, { parent_id: 'c1', area_id: null })).toEqual(['c3']);
  });

  test('indent of a root task goes under the previous root, after its children', () => {
    const t = world();
    const plan = commands(ctx(t), 'indent', task('t1'), {});
    const moved = apply(t, plan.commands);
    expect(order(moved, { parent_id: 'p1', area_id: null })).toEqual(['c1', 'c3', 't1']);
    expect(moved.items.t1?.area_id).toBeNull();
  });

  test('outdent of a grandchild lands right after its parent', () => {
    const t = world();
    const plan = commands(ctx(t), 'outdent', task('g1'), {});
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'g1', parent_id: 'p1', area_id: null, position: 'a3' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'items', id: 'g1', parent_id: 'c3', area_id: null, position: 'a0' },
    ]);
    expect(order(apply(t, plan.commands), { parent_id: 'p1', area_id: null })).toEqual([
      'c1',
      'c3',
      'g1',
    ]);
  });

  test('outdent of a child of a root lands in the area between that root and the next root', () => {
    const t = world();
    const plan = commands(ctx(t), 'outdent', task('c1'), {});
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'c1', parent_id: null, area_id: 'home', position: 'a0V' },
    ]);
    expect(order(apply(t, plan.commands), { parent_id: null, area_id: 'home' })).toEqual([
      'p1',
      'c1',
      't1',
    ]);
  });

  test('move.under appends as the last child; undo restores the root placement', () => {
    const t = world();
    const plan = commands(ctx(t), 'move.under', task('i1'), { parent_id: 'p2' });
    expect(plan.commands).toEqual([
      { op: 'move', table: 'items', id: 'i1', parent_id: 'p2', area_id: null, position: 'a0' },
    ]);
    expect(plan.undo).toEqual([
      { op: 'move', table: 'items', id: 'i1', parent_id: null, area_id: null, position: 'a0' },
    ]);
    const nested = commands(ctx(t), 'move.under', task('c1'), { parent_id: 'c3' });
    expect(order(apply(t, nested.commands), { parent_id: 'c3', area_id: null })).toEqual([
      'g1',
      'c1',
    ]);
  });

  test('reorder among items', () => {
    const t = world();
    const inbox = { parent_id: null, area_id: null };
    const down = commands(ctx(t), 'reorder', task('i1'), { to: 'down' });
    expect(down.commands).toEqual([
      { op: 'move', table: 'items', id: 'i1', parent_id: null, area_id: null, position: 'a2' },
    ]);
    expect(down.undo).toEqual([
      { op: 'move', table: 'items', id: 'i1', parent_id: null, area_id: null, position: 'a0' },
    ]);
    expect(order(apply(t, down.commands), inbox)).toEqual(['i2', 'i1']);

    const p1 = { parent_id: 'p1', area_id: null };
    const up = commands(ctx(t), 'reorder', task('c3'), { to: 'up' });
    expect(order(apply(t, up.commands), p1)).toEqual(['c3', 'c1']);
    const before = commands(ctx(t), 'reorder', task('c3'), { to: 'before', id: 'c1' });
    expect(order(apply(t, before.commands), p1)).toEqual(['c3', 'c1']);
    const last = commands(ctx(t), 'reorder', task('c1'), { to: 'last' });
    expect(order(apply(t, last.commands), p1)).toEqual(['c3', 'c1']);
    expect(planAction(ctx(t), 'reorder', task('c3'), { to: 'after', id: 'c1' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(planAction(ctx(t), 'reorder', task('c3'), { to: 'down' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
  });

  test('reorder among areas ignores deleted areas', () => {
    const t = world();
    const first = commands(ctx(t), 'reorder', areaRef('work'), { to: 'first' });
    expect(first.commands).toEqual([{ op: 'move', table: 'areas', id: 'work', position: 'Zz' }]);
    expect(first.undo).toEqual([{ op: 'move', table: 'areas', id: 'work', position: 'a1' }]);
    expect(areaOrder(apply(t, first.commands))).toEqual(['work', 'home']);
    const after = commands(ctx(t), 'reorder', areaRef('home'), { to: 'after', id: 'work' });
    expect(areaOrder(apply(t, after.commands))).toEqual(['work', 'home']);
  });
});

test('planning never mutates the tables', () => {
  const t = world();
  const snapshot = structuredClone(t);
  commands(ctx(t), 'outdent', task('c1'), {});
  commands(ctx(t), 'delete', areaRef('home'), {});
  commands(ctx(t), 'task.create', { parent_id: null, area_id: null, after: 'i1' }, { title: 'x' });
  expect(t).toEqual(snapshot);
});
