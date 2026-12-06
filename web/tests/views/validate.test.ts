import { describe, expect, test } from 'bun:test';
import { validateViewDef, type ViewDef, type ViewDefError } from '../../src/views/index.ts';

/** `path code` of each error, for compact assertions. */
function problems(input: unknown): string[] {
  const result = validateViewDef(input);
  return result.ok ? [] : result.errors.map((error: ViewDefError) => `${error.path} ${error.code}`);
}

describe('validateViewDef', () => {
  test('accepts a full definition and returns only its four view keys', () => {
    const def: ViewDef = {
      scope: { type: 'person', id: 'p-1' },
      filter: {
        status: ['open', 'backlog'],
        kind: ['task'],
        date: { from: 'week_start', to: 'today+14' },
        assignee: ['p-1', 'p_2'],
        text: 'shop',
      },
      group_by: 'date',
      sort: '-updated_at',
    };
    expect(validateViewDef({ name: 'Errands', position: 'a9', ...def })).toEqual({ ok: true, def });
  });

  test('absent filter, group_by, and sort take the column defaults', () => {
    expect(validateViewDef({ scope: { type: 'inbox' } })).toEqual({
      ok: true,
      def: { scope: { type: 'inbox' }, filter: {}, group_by: 'none', sort: 'position' },
    });
  });

  test('accepts every scope type, filter shorthand, group_by, and sort key', () => {
    for (const scope of [
      { type: 'all' },
      { type: 'inbox' },
      { type: 'trash' },
      { type: 'area', id: 'a' },
      { type: 'item', id: 'b' },
      { type: 'person', id: 'c' },
    ]) {
      expect(problems({ scope })).toEqual([]);
    }
    for (const filter of [
      { date: 'none' },
      { date: 'any' },
      { assignee: 'none' },
      { assignee: 'any' },
    ]) {
      expect(problems({ scope: { type: 'all' }, filter })).toEqual([]);
    }
    for (const group_by of ['none', 'status', 'area', 'date', 'assignee', 'kind']) {
      expect(problems({ scope: { type: 'all' }, group_by })).toEqual([]);
    }
    for (const key of [
      'position',
      'date',
      'title',
      'created_at',
      'updated_at',
      'completed_at',
      'deleted_at',
    ]) {
      expect(problems({ scope: { type: 'all' }, sort: key })).toEqual([]);
      expect(problems({ scope: { type: 'all' }, sort: `-${key}` })).toEqual([]);
    }
  });

  test('the definition and the scope must be objects', () => {
    expect(problems(null)).toEqual([' bad_value']);
    expect(problems([])).toEqual([' bad_value']);
    expect(problems({})).toEqual(['scope missing_value']);
    expect(problems({ scope: 'all' })).toEqual(['scope bad_value']);
  });

  test('scope type and id', () => {
    expect(problems({ scope: {} })).toEqual(['scope.type missing_value']);
    expect(problems({ scope: { type: 'project', id: 'x' } })).toEqual(['scope.type bad_value']);
    expect(problems({ scope: { type: 'area' } })).toEqual(['scope.id missing_value']);
    expect(problems({ scope: { type: 'item', id: 'has space' } })).toEqual(['scope.id bad_id']);
    expect(problems({ scope: { type: 'person', id: 7 } })).toEqual(['scope.id bad_id']);
    expect(problems({ scope: { type: 'item', id: 'x'.repeat(65) } })).toEqual(['scope.id bad_id']);
    expect(problems({ scope: { type: 'all', id: 'x' } })).toEqual(['scope.id unknown_key']);
    expect(problems({ scope: { type: 'inbox', area: 'x' } })).toEqual(['scope.area unknown_key']);
  });

  test('filter keys and values', () => {
    const scope = { type: 'all' };
    expect(problems({ scope, filter: [] })).toEqual(['filter bad_value']);
    expect(problems({ scope, filter: { colour: 'red' } })).toEqual(['filter.colour unknown_key']);
    expect(problems({ scope, filter: { status: 'open' } })).toEqual(['filter.status bad_value']);
    expect(problems({ scope, filter: { status: ['open', 'closed'] } })).toEqual([
      'filter.status[1] bad_value',
    ]);
    expect(problems({ scope, filter: { kind: ['area'] } })).toEqual(['filter.kind[0] bad_value']);
    expect(problems({ scope, filter: { date: 'today' } })).toEqual(['filter.date bad_value']);
    expect(problems({ scope, filter: { date: null } })).toEqual(['filter.date bad_value']);
    expect(problems({ scope, filter: { date: { from: 'tomorrow' } } })).toEqual([
      'filter.date.from bad_value',
    ]);
    expect(problems({ scope, filter: { date: { to: '2026-02-30' } } })).toEqual([
      'filter.date.to bad_value',
    ]);
    expect(problems({ scope, filter: { date: { until: 'today' } } })).toEqual([
      'filter.date.until unknown_key',
    ]);
    expect(problems({ scope, filter: { assignee: 'ann' } })).toEqual(['filter.assignee bad_value']);
    expect(problems({ scope, filter: { assignee: ['ann', 'b b'] } })).toEqual([
      'filter.assignee[1] bad_id',
    ]);
    expect(problems({ scope, filter: { text: 3 } })).toEqual(['filter.text bad_value']);
  });

  test('group_by and sort', () => {
    const scope = { type: 'all' };
    expect(problems({ scope, group_by: 'person' })).toEqual(['group_by bad_value']);
    expect(problems({ scope, group_by: null })).toEqual(['group_by bad_value']);
    expect(problems({ scope, sort: 'name' })).toEqual(['sort bad_value']);
    expect(problems({ scope, sort: '--date' })).toEqual(['sort bad_value']);
    expect(problems({ scope, sort: '-' })).toEqual(['sort bad_value']);
    expect(problems({ scope, sort: 'date-' })).toEqual(['sort bad_value']);
  });

  test('collects every error with a readable message', () => {
    const result = validateViewDef({
      scope: { type: 'area' },
      filter: { status: ['nope'], date: { from: 'soon' } },
      group_by: 'colour',
      sort: 'size',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => error.path)).toEqual([
      'scope.id',
      'filter.status[0]',
      'filter.date.from',
      'group_by',
      'sort',
    ]);
    expect(result.errors.find((error) => error.path === 'filter.date.from')?.message).toContain(
      'week_start',
    );
  });
});
