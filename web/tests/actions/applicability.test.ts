import { describe, expect, test } from 'bun:test';
import {
  ACTION_HANDLERS,
  applicableActions,
  checkAction,
  isActionId,
  moveUnderTargets,
} from '../../src/actions/index.ts';
import { ACTIONS } from '../../src/contract.ts';
import { world } from './fixtures.ts';

describe('registry coverage', () => {
  test('every registry action has a predicate and a planner, and nothing else does', () => {
    const registry = ACTIONS.map((a) => a.id).sort();
    expect(Object.keys(ACTION_HANDLERS).sort()).toEqual(registry);
    for (const id of registry) {
      expect(isActionId(id)).toBe(true);
      if (!isActionId(id)) continue;
      expect(typeof ACTION_HANDLERS[id].applies).toBe('function');
      expect(typeof ACTION_HANDLERS[id].plan).toBe('function');
    }
    expect(isActionId('task.fly')).toBe(false);
  });
});

describe('applicableActions', () => {
  const t = world();

  test('Inbox root task', () => {
    expect(applicableActions(t, { type: 'task', id: 'i1' })).toEqual([
      'rename',
      'delete',
      'note.edit',
      'open',
      'reorder',
      'date.set',
      'assignee.set',
      'complete',
      'backlog.send',
      'area.move',
      'move.under',
      'child.add',
      'convert.to_project',
    ]);
  });

  test('nested task: no area move or conversion, indent and outdent available', () => {
    expect(applicableActions(t, { type: 'task', id: 'c3' })).toEqual([
      'rename',
      'delete',
      'note.edit',
      'open',
      'reorder',
      'date.set',
      'assignee.set',
      'complete',
      'backlog.send',
      'indent',
      'outdent',
      'move.under',
      'child.add',
    ]);
  });

  test('project: never nests, converts to task', () => {
    expect(applicableActions(t, { type: 'project', id: 'p1' })).toEqual([
      'rename',
      'delete',
      'note.edit',
      'open',
      'reorder',
      'date.set',
      'assignee.set',
      'complete',
      'backlog.send',
      'area.move',
      'child.add',
      'convert.to_task',
    ]);
  });

  test('done and backlog items offer the matching status actions', () => {
    const done = applicableActions(t, { type: 'task', id: 't1' });
    expect(done).toContain('reopen');
    expect(done).not.toContain('complete');
    expect(done).not.toContain('backlog.send');
    expect(done).not.toContain('backlog.restore');
    const backlog = applicableActions(t, { type: 'task', id: 'i2' });
    expect(backlog).toContain('complete');
    expect(backlog).toContain('backlog.restore');
    expect(backlog).toContain('date.clear');
    expect(backlog).toContain('assignee.clear');
    expect(backlog).not.toContain('backlog.send');
    expect(backlog).not.toContain('reopen');
  });

  test('area and person', () => {
    expect(applicableActions(t, { type: 'area', id: 'home' })).toEqual([
      'rename',
      'delete',
      'note.edit',
      'open',
      'reorder',
      'color.set',
    ]);
    expect(applicableActions(t, { type: 'person', id: 'ann' })).toEqual([
      'rename',
      'delete',
      'open',
    ]);
  });

  test('rows in Trash only restore, and only when deleted themselves', () => {
    expect(applicableActions(t, { type: 'task', id: 'c2' })).toEqual(['restore']);
    expect(applicableActions(t, { type: 'area', id: 'old' })).toEqual(['restore']);
    expect(applicableActions(t, { type: 'person', id: 'bob' })).toEqual(['restore']);
    expect(applicableActions(t, { type: 'project', id: 'p3' })).toEqual([]);
    expect(applicableActions(t, { type: 'task', id: 'x1' })).toEqual([]);
  });

  test('unknown rows and kind mismatches list nothing', () => {
    expect(applicableActions(t, { type: 'task', id: 'nope' })).toEqual([]);
    expect(applicableActions(t, { type: 'task', id: 'p1' })).toEqual([]);
    expect(applicableActions(t, { type: 'area', id: 'i1' })).toEqual([]);
  });
});

describe('checkAction reasons', () => {
  const t = world();
  const task = (id: string) => ({ type: 'task' as const, id });

  test('move.under excludes the task itself, its descendants, and Trash', () => {
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'c3' })).toEqual({
      ok: false,
      reason: 'cycle',
    });
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'g1' })).toEqual({
      ok: false,
      reason: 'cycle',
    });
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'p1' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'x1' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'gone' })).toEqual({
      ok: false,
      reason: 'target_missing',
    });
    expect(checkAction(t, 'move.under', task('c3'), { parent_id: 'p2' })).toEqual({ ok: true });
    expect(
      moveUnderTargets(t, 'c3')
        .map((i) => i.id)
        .sort(),
    ).toEqual(['c1', 'i1', 'i2', 'p2', 't1']);
  });

  test('projects never nest', () => {
    const p1 = { type: 'project' as const, id: 'p1' };
    expect(checkAction(t, 'move.under', p1)).toEqual({ ok: false, reason: 'wrong_type' });
    expect(checkAction(t, 'indent', p1)).toEqual({ ok: false, reason: 'wrong_type' });
    expect(checkAction(t, 'outdent', p1)).toEqual({ ok: false, reason: 'wrong_type' });
    expect(moveUnderTargets(t, 'p1')).toEqual([]);
  });

  test('root-only actions refuse nested tasks', () => {
    expect(checkAction(t, 'convert.to_project', task('c1'))).toEqual({
      ok: false,
      reason: 'not_root',
    });
    expect(checkAction(t, 'area.move', task('c1'))).toEqual({ ok: false, reason: 'not_root' });
    expect(checkAction(t, 'convert.to_project', task('t1'))).toEqual({ ok: true });
    expect(checkAction(t, 'convert.to_task', task('t1'))).toEqual({
      ok: false,
      reason: 'wrong_type',
    });
  });

  test('tree edges', () => {
    expect(checkAction(t, 'indent', task('c1'))).toEqual({
      ok: false,
      reason: 'no_previous_sibling',
    });
    // c2 before c3 is deleted, so c3 indents under c1.
    expect(checkAction(t, 'indent', task('c3'))).toEqual({ ok: true });
    expect(checkAction(t, 'outdent', task('i1'))).toEqual({ ok: false, reason: 'no_parent' });
    expect(checkAction(t, 'reorder', task('g1'))).toEqual({ ok: false, reason: 'no_siblings' });
    expect(checkAction(t, 'reorder', task('c1'), { to: 'up' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(checkAction(t, 'reorder', task('c1'), { to: 'down' })).toEqual({ ok: true });
    expect(checkAction(t, 'reorder', task('c1'), { to: 'after', id: 'i1' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
  });

  test('status, set, and deletion state', () => {
    expect(checkAction(t, 'complete', task('t1'))).toEqual({ ok: false, reason: 'status' });
    expect(checkAction(t, 'reopen', task('i1'))).toEqual({ ok: false, reason: 'status' });
    expect(checkAction(t, 'backlog.restore', task('i1'))).toEqual({ ok: false, reason: 'status' });
    expect(checkAction(t, 'date.clear', task('i1'))).toEqual({ ok: false, reason: 'unset' });
    expect(checkAction(t, 'assignee.clear', task('i1'))).toEqual({ ok: false, reason: 'unset' });
    expect(checkAction(t, 'restore', task('i1'))).toEqual({ ok: false, reason: 'not_deleted' });
    expect(checkAction(t, 'restore', task('x1'))).toEqual({ ok: false, reason: 'not_deleted' });
    expect(checkAction(t, 'rename', task('x1'))).toEqual({ ok: false, reason: 'in_trash' });
    expect(checkAction(t, 'open', task('c2'))).toEqual({ ok: false, reason: 'in_trash' });
    expect(checkAction(t, 'rename', task('nope'))).toEqual({ ok: false, reason: 'missing' });
  });

  test('argument checks', () => {
    expect(checkAction(t, 'date.set', task('i1'), { date: '2026-02-30' })).toEqual({
      ok: false,
      reason: 'invalid_value',
    });
    expect(checkAction(t, 'date.set', task('i1'), { date: 'tomorrow' })).toEqual({
      ok: false,
      reason: 'invalid_value',
    });
    expect(checkAction(t, 'date.set', task('i1'), { date: '2028-02-29' })).toEqual({ ok: true });
    expect(checkAction(t, 'assignee.set', task('i1'), { assignee_id: 'bob' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(checkAction(t, 'assignee.set', task('i2'))).toEqual({ ok: false, reason: 'no_target' });
    expect(checkAction(t, 'area.move', task('i1'), { area_id: 'old' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(checkAction(t, 'area.move', task('i1'), { area_id: null })).toEqual({
      ok: false,
      reason: 'no_change',
    });
    expect(checkAction(t, 'rename', task('i1'), { text: 'i1' })).toEqual({
      ok: false,
      reason: 'no_change',
    });
  });

  test('create placements', () => {
    expect(checkAction(t, 'task.create', { parent_id: 'p1', area_id: null })).toEqual({ ok: true });
    expect(checkAction(t, 'project.create', { parent_id: 'p1', area_id: null })).toEqual({
      ok: false,
      reason: 'invalid_placement',
    });
    expect(checkAction(t, 'task.create', { parent_id: 'p1', area_id: 'home' })).toEqual({
      ok: false,
      reason: 'invalid_placement',
    });
    expect(checkAction(t, 'task.create', { parent_id: 'x1', area_id: null })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(checkAction(t, 'project.create', { parent_id: null, area_id: 'old' })).toEqual({
      ok: false,
      reason: 'target_in_trash',
    });
    expect(checkAction(t, 'project.create', { parent_id: null, area_id: 'nope' })).toEqual({
      ok: false,
      reason: 'target_missing',
    });
    expect(checkAction(t, 'task.create', { parent_id: 'p1', area_id: null, after: 'c2' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
    expect(checkAction(t, 'area.create', { after: 'old' })).toEqual({
      ok: false,
      reason: 'not_sibling',
    });
    expect(checkAction(t, 'person.create', null)).toEqual({ ok: true });
  });

  test('area.move needs a destination', () => {
    const lonely = world();
    for (const a of Object.values(lonely.areas)) a.deleted_at = '2026-12-06T09:30:00.000Z';
    expect(checkAction(lonely, 'area.move', task('i1'))).toEqual({
      ok: false,
      reason: 'no_target',
    });
  });
});
