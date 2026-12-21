import { describe, expect, test } from 'bun:test';
import type { Area, Command, Item, Person, RejectCode } from '../../src/contract.ts';
import { emptyTables, type Tables } from '../../src/model/tree.ts';
import { appendPosition, applyCommand, keyBetween, validateCommand } from '../../src/sync/index.ts';

const T0 = '2026-12-06T09:00:00.000Z';
const NOW = '2026-12-06T10:00:00.000Z';

function item(id: string, fields: Partial<Item> = {}): Item {
  return {
    id,
    title: id,
    body: '',
    position: 'a0',
    area_id: null,
    parent_id: null,
    status: 'open',
    completed_at: null,
    date: null,
    assignee_id: null,
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...fields,
  };
}

function area(id: string, fields: Partial<Area> = {}): Area {
  return {
    id,
    name: id,
    body: '',
    position: 'a0',
    color: null,
    icon: null,
    parent_id: null,
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...fields,
  };
}

function person(id: string, fields: Partial<Person> = {}): Person {
  return {
    id,
    name: id,
    avatar: null,
    created_at: T0,
    updated_at: T0,
    deleted_at: null,
    ...fields,
  };
}

function tables(rows: { areas?: Area[]; items?: Item[]; people?: Person[] } = {}): Tables {
  const t = emptyTables();
  for (const a of rows.areas ?? []) t.areas[a.id] = a;
  for (const i of rows.items ?? []) t.items[i.id] = i;
  for (const p of rows.people ?? []) t.people[p.id] = p;
  return t;
}

const apply = (t: Tables, command: Command): Tables => applyCommand(t, command, NOW);

describe('positions', () => {
  test('keyBetween produces the contract keys (§1)', () => {
    expect(keyBetween(null, null)).toBe('a0');
    expect(keyBetween('a0', null)).toBe('a1');
    expect(keyBetween('a0', 'a1')).toBe('a0V');
    expect(keyBetween(null, 'a0')).toBe('Zz');
  });

  test('appendPosition goes after the greatest sibling, deleted ones included', () => {
    const t = tables({
      items: [
        item('x', { position: 'a0' }),
        item('y', { position: 'a3', deleted_at: T0 }),
        item('other-area', { position: 'a9', area_id: 'A' }),
        item('child', { position: 'a7', parent_id: 'x' }),
      ],
    });
    expect(appendPosition(t, 'items')).toBe('a4');
    expect(appendPosition(t, 'items', { parent_id: null, area_id: 'A' })).toBe('aA');
    expect(appendPosition(t, 'items', { parent_id: 'x', area_id: null })).toBe('a8');
    expect(appendPosition(t, 'items', { parent_id: 'child', area_id: null })).toBe('a0');
    expect(appendPosition(t, 'items', undefined, 'y')).toBe('a1');
  });
});

describe('put', () => {
  test('creates an item with defaults and an appended position', () => {
    const t = tables({ items: [item('x', { position: 'a5' })] });
    const next = apply(t, {
      op: 'put',
      table: 'items',
      id: 'n',
      values: { title: 'New' },
    });
    expect(next.items.n).toEqual({
      id: 'n',
      title: 'New',
      body: '',
      position: 'a6',
      area_id: null,
      parent_id: null,
      status: 'open',
      completed_at: null,
      date: null,
      assignee_id: null,
      created_at: NOW,
      updated_at: NOW,
      deleted_at: null,
    });
  });

  test('is pure and shares what it did not write', () => {
    const t = tables({ areas: [area('A')], items: [item('x')] });
    const before = structuredClone(t);
    const next = apply(t, {
      op: 'put',
      table: 'items',
      id: 'n',
      values: { title: '' },
    });
    expect(t).toEqual(before);
    expect(next.areas).toBe(t.areas);
    expect(next.items).not.toBe(t.items);
    expect(next.items.x).toBe(t.items.x!);
  });

  test('status done stamps completed_at', () => {
    const next = apply(tables(), {
      op: 'put',
      table: 'items',
      id: 'n',
      values: { title: 'Done already', status: 'done' },
    });
    expect(next.items.n?.completed_at).toBe(NOW);
  });

  test('placement_trashed and placement_missing land in Inbox as a root', () => {
    const t = tables({
      areas: [area('gone', { deleted_at: T0 }), area('A')],
      items: [
        item('P', { deleted_at: T0 }),
        item('Q', { area_id: 'gone' }),
        item('R', { parent_id: 'P' }),
        item('ok', { area_id: 'A' }),
      ],
    });
    const put = (id: string, values: Record<string, unknown>): Item | undefined =>
      apply(t, { op: 'put', table: 'items', id, values: { title: id, ...values } }).items[id];
    // Parent deleted, parent's area deleted, ancestor deleted, parent missing, area deleted.
    for (const [id, values] of [
      ['a', { parent_id: 'P' }],
      ['b', { parent_id: 'Q' }],
      ['c', { parent_id: 'R' }],
      ['d', { parent_id: 'missing' }],
      ['e', { area_id: 'gone' }],
      ['f', { area_id: 'missing' }],
    ] as const) {
      expect(put(id, values)).toMatchObject({ parent_id: null, area_id: null });
    }
    expect(put('g', { parent_id: 'ok' })).toMatchObject({ parent_id: 'ok', area_id: null });
    expect(put('h', { area_id: 'A' })).toMatchObject({ parent_id: null, area_id: 'A' });
  });

  test('assignee_unavailable leaves the item unassigned', () => {
    const t = tables({ people: [person('alive'), person('gone', { deleted_at: T0 })] });
    const put = (id: string, assignee: string): string | null | undefined =>
      apply(t, {
        op: 'put',
        table: 'items',
        id,
        values: { title: id, assignee_id: assignee },
      }).items[id]?.assignee_id;
    expect(put('a', 'alive')).toBe('alive');
    expect(put('b', 'gone')).toBeNull();
    expect(put('c', 'missing')).toBeNull();
  });

  test('row_exists leaves the row alone', () => {
    const t = tables({ items: [item('x', { title: 'Old' })] });
    const next = apply(t, {
      op: 'put',
      table: 'items',
      id: 'x',
      values: { title: 'New' },
    });
    expect(next.items).toBe(t.items);
  });

  test('areas, people and views take their defaults', () => {
    let t = tables({ areas: [area('A', { position: 'a2' })] });
    t = apply(t, { op: 'put', table: 'areas', id: 'B', values: { name: 'Home' } });
    t = apply(t, { op: 'put', table: 'people', id: 'p', values: { name: 'Sam' } });
    t = apply(t, {
      op: 'put',
      table: 'views',
      id: 'v',
      values: { name: 'Mine', scope: { type: 'person', id: 'p' } },
    });
    expect(t.areas.B).toMatchObject({ name: 'Home', body: '', color: null, position: 'a3' });
    expect(t.people.p).toMatchObject({ name: 'Sam', deleted_at: null, created_at: NOW });
    expect(t.views.v).toMatchObject({
      scope: { type: 'person', id: 'p' },
      filter: {},
      group_by: 'none',
      sort: 'position',
      position: 'a0',
    });
  });
});

describe('patch', () => {
  test('sets listed columns and manages completed_at', () => {
    const t = tables({ items: [item('x')] });
    const done = apply(t, { op: 'patch', table: 'items', id: 'x', values: { status: 'done' } });
    expect(done.items.x).toMatchObject({ status: 'done', completed_at: NOW, updated_at: NOW });
    const again = applyCommand(
      done,
      { op: 'patch', table: 'items', id: 'x', values: { status: 'done' } },
      '2026-12-07T00:00:00.000Z',
    );
    expect(again.items.x?.completed_at).toBe(NOW);
    const open = apply(done, { op: 'patch', table: 'items', id: 'x', values: { status: 'open' } });
    expect(open.items.x).toMatchObject({ status: 'open', completed_at: null });
  });

  test('assignee_unavailable drops only that column', () => {
    const t = tables({
      items: [item('x', { assignee_id: null })],
      people: [person('gone', { deleted_at: T0 })],
    });
    const next = apply(t, {
      op: 'patch',
      table: 'items',
      id: 'x',
      values: { assignee_id: 'gone', title: 'Still renamed' },
    });
    expect(next.items.x).toMatchObject({ assignee_id: null, title: 'Still renamed' });
  });

  test('edit_in_trash applies and the row stays in Trash; missing_row is a no-op', () => {
    const t = tables({ items: [item('x', { deleted_at: T0 })] });
    const next = apply(t, { op: 'patch', table: 'items', id: 'x', values: { title: 'Edited' } });
    expect(next.items.x).toMatchObject({ title: 'Edited', deleted_at: T0 });
    const missing = apply(t, { op: 'patch', table: 'items', id: 'nope', values: { title: 'x' } });
    expect(missing.items).toBe(t.items);
    const empty = apply(t, { op: 'patch', table: 'items', id: 'x', values: {} });
    expect(empty.items).toBe(t.items);
  });
});

describe('move', () => {
  const t = tables({
    areas: [area('A'), area('gone', { deleted_at: T0 })],
    items: [
      item('a', { position: 'a1' }),
      item('a1', { parent_id: 'a', position: 'a0' }),
      item('a2', { parent_id: 'a1', position: 'a0' }),
      item('trashed', { position: 'a2', deleted_at: T0 }),
      item('in-area', { area_id: 'A', position: 'a5' }),
    ],
  });
  const move = (id: string, parent_id: string | null, area_id: string | null, position?: string) =>
    apply(t, {
      op: 'move',
      table: 'items',
      id,
      parent_id,
      area_id,
      ...(position === undefined ? {} : { position }),
    }).items;

  test('reparents and appends at the end of the target siblings', () => {
    expect(move('a2', 'a', null)?.a2).toMatchObject({
      parent_id: 'a',
      area_id: null,
      position: 'a1',
    });
    expect(move('a', null, 'A')?.a).toMatchObject({
      parent_id: null,
      area_id: 'A',
      position: 'a6',
    });
    expect(move('a', null, null, 'Zz')?.a?.position).toBe('Zz');
  });

  test('blocked moves are no-ops', () => {
    expect(move('a', 'a2', null)).toBe(t.items); // move_cycle
    expect(move('a', 'a', null)).toBe(t.items); // move_cycle (self)
    expect(move('a', 'trashed', null)).toBe(t.items); // move_target_trashed
    expect(move('a', 'missing', null)).toBe(t.items); // move_target_missing
    expect(move('a', null, 'gone')).toBe(t.items); // move_target_trashed (area)
    expect(move('missing', null, null)).toBe(t.items); // missing_row
  });

  test('areas and views reorder by position', () => {
    const next = apply(t, { op: 'move', table: 'areas', id: 'A', position: 'Zz' });
    expect(next.areas.A?.position).toBe('Zz');
  });
});

describe('delete and restore', () => {
  test('delete stamps deleted_at once', () => {
    const t = tables({ items: [item('x')] });
    const deleted = apply(t, { op: 'delete', table: 'items', id: 'x' });
    expect(deleted.items.x?.deleted_at).toBe(NOW);
    const again = applyCommand(deleted, { op: 'delete', table: 'items', id: 'x' }, T0);
    expect(again.items).toBe(deleted.items);
  });

  test('restore clears deleted_at; restore_to_inbox when the parent or area is in Trash', () => {
    const t = tables({
      areas: [area('gone', { deleted_at: T0 })],
      items: [
        item('P', { deleted_at: T0 }),
        item('child', { parent_id: 'P', deleted_at: T0 }),
        item('root', { area_id: 'gone', deleted_at: T0 }),
        item('plain', { deleted_at: T0 }),
      ],
    });
    const restore = (id: string): Item | undefined =>
      apply(t, { op: 'restore', table: 'items', id }).items[id];
    // Appended after the Inbox roots (P at a0, plain at a0): a1.
    for (const id of ['child', 'root']) {
      expect(restore(id)).toMatchObject({
        deleted_at: null,
        parent_id: null,
        area_id: null,
        position: 'a1',
      });
    }
    expect(restore('plain')).toMatchObject({ deleted_at: null, updated_at: NOW });
    const restoredParent = apply(t, { op: 'restore', table: 'items', id: 'P' });
    expect(
      applyCommand(restoredParent, { op: 'restore', table: 'items', id: 'child' }, NOW).items.child,
    ).toMatchObject({ parent_id: 'P', deleted_at: null });
  });

  test('conflict rows can be dismissed', () => {
    const t = emptyTables();
    t.conflicts.c1 = {
      id: 'c1',
      seq: 1,
      client_id: 'c',
      client_seq: 1,
      op: 'put',
      row_table: 'items',
      row_id: 'x',
      rule: 'placement_trashed',
      command: { op: 'put', table: 'items', id: 'x', values: {} },
      detail: {},
      created_at: T0,
      updated_at: T0,
      deleted_at: null,
    };
    expect(apply(t, { op: 'delete', table: 'conflicts', id: 'c1' }).conflicts.c1?.deleted_at).toBe(
      NOW,
    );
  });
});

describe('validation', () => {
  test('malformed commands are hard rejects and apply nothing', () => {
    const cases: [unknown, RejectCode][] = [
      [{ op: 'put', table: 'items', id: 'x', values: { title: 42 } }, 'bad_value'],
      [{ op: 'put', table: 'items', id: 'x', values: {} }, 'missing_value'],
      [{ op: 'nuke', table: 'items', id: 'x' }, 'unknown_op'],
      [{ op: 'delete', table: 'tasks', id: 'x' }, 'unknown_table'],
      [{ op: 'delete', table: 'items', id: 'bad id!' }, 'bad_id'],
      [{ op: 'patch', table: 'items', id: 'x', values: { position: 'a1' } }, 'readonly_column'],
      [{ op: 'patch', table: 'items', id: 'x', values: { colour: 'red' } }, 'unknown_column'],
      [
        {
          op: 'put',
          table: 'items',
          id: 'x',
          values: { title: 'P', parent_id: 'y', area_id: 'z' },
        },
        'invalid_placement',
      ],
      [{ op: 'move', table: 'items', id: 'x', parent_id: 'a', area_id: 'b' }, 'invalid_placement'],
      [{ op: 'move', table: 'items', id: 'x', parent_id: null }, 'missing_value'],
      [{ op: 'put', table: 'conflicts', id: 'x', values: {} }, 'bad_command'],
      [{ op: 'patch', table: 'items', id: 'x', values: { date: '2026-02-30' } }, 'bad_value'],
      [{ op: 'patch', table: 'areas', id: 'x', values: { color: 'teal' } }, 'bad_value'],
      [{ op: 'patch', table: 'areas', id: 'x', values: { icon: 'not-an-icon' } }, 'bad_value'],
      [{ op: 'patch', table: 'views', id: 'x', values: { sort: '-rank' } }, 'bad_value'],
      [{ op: 'patch', table: 'views', id: 'x', values: { scope: { type: 'area' } } }, 'bad_value'],
      [
        { op: 'patch', table: 'people', id: 'x', values: { avatar: 'https://x/a.png' } },
        'bad_value',
      ],
      [
        { op: 'patch', table: 'people', id: 'x', values: { avatar: 'data:image/gif;base64,R0lG' } },
        'bad_value',
      ],
      [
        { op: 'patch', table: 'people', id: 'x', values: { avatar: 'data:image/png;base64,abc' } },
        'bad_value',
      ],
      [
        {
          op: 'patch',
          table: 'people',
          id: 'x',
          values: { avatar: `data:image/jpeg;base64,${'A'.repeat(65_536)}` },
        },
        'bad_value',
      ],
      [{ op: 'patch', table: 'items', id: 'x', values: { avatar: null } }, 'unknown_column'],
    ];
    for (const [command, code] of cases) {
      expect({ command, code: validateCommand(command)?.code }).toEqual({ command, code });
    }
    const t = tables({ items: [item('x')] });
    const next = apply(t, {
      op: 'patch',
      table: 'items',
      id: 'x',
      values: { title: 42 },
    } as unknown as Command);
    expect(next.items).toBe(t.items);
  });

  test('well-formed commands pass', () => {
    const ok: Command[] = [
      {
        op: 'put',
        table: 'items',
        id: 'x',
        values: { title: '', date: '2028-02-29' },
      },
      { op: 'patch', table: 'areas', id: 'x', values: { color: 'purple', body: 'b' } },
      { op: 'move', table: 'items', id: 'x', parent_id: null, area_id: null },
      { op: 'move', table: 'views', id: 'x', position: 'a0V' },
      {
        op: 'patch',
        table: 'views',
        id: 'x',
        values: {
          sort: '-deleted_at',
          filter: { status: ['open'], date: { to: 'today+3' }, assignee: 'none', text: 'x' },
        },
      },
      { op: 'restore', table: 'people', id: 'x' },
      {
        op: 'put',
        table: 'people',
        id: 'x',
        values: { name: 'A', avatar: 'data:image/png;base64,iVBORw0KGgo=' },
      },
      {
        op: 'patch',
        table: 'people',
        id: 'x',
        values: { avatar: 'data:image/webp;base64,UklGRg==' },
      },
      { op: 'patch', table: 'people', id: 'x', values: { avatar: null } },
    ];
    for (const command of ok)
      expect({ command, error: validateCommand(command) }).toEqual({ command, error: null });
  });
});

describe('sub-areas (contract §3, §7)', () => {
  const put = (id: string, values: Record<string, unknown>): Command => ({
    op: 'put',
    table: 'areas',
    id,
    values: { name: id, ...values },
  });
  const moveArea = (
    id: string,
    position: string,
    parent?: { parent_id: string | null },
  ): Command => ({
    op: 'move',
    table: 'areas',
    id,
    position,
    ...parent,
  });
  const parentOf = (t: Tables, id: string): string | null | undefined => t.areas[id]?.parent_id;

  const world = tables({
    areas: [
      area('top', { position: 'a0' }),
      area('other', { position: 'a1' }),
      area('sub', { position: 'a0', parent_id: 'top' }),
      area('gone', { position: 'a2', deleted_at: T0 }),
      area('gone-sub', { position: 'a0', parent_id: 'gone' }),
    ],
  });

  test('put under a top-level area creates a sub-area appended among its siblings', () => {
    const next = apply(world, put('new', { parent_id: 'top' }));
    expect(next.areas.new).toMatchObject({ parent_id: 'top', position: 'a1', deleted_at: null });
    expect(apply(world, put('plain', {})).areas.plain).toMatchObject({
      parent_id: null,
      position: 'a3', // after gone (deleted ones count), top-level siblings only
    });
  });

  test('placement_missing, placement_trashed, area_too_deep: created top-level, position kept', () => {
    for (const parent of ['nope', 'gone', 'gone-sub', 'sub']) {
      const next = apply(world, put('new', { parent_id: parent, position: 'a5' }));
      expect(next.areas.new).toMatchObject({ parent_id: null, position: 'a5' });
    }
  });

  test('an area cannot be its own parent', () => {
    expect(validateCommand(put('x', { parent_id: 'x' }))?.code).toBe('invalid_placement');
    expect(validateCommand(moveArea('x', 'a0', { parent_id: 'x' }))?.code).toBe(
      'invalid_placement',
    );
    expect(validateCommand(moveArea('x', 'a0', { parent_id: null }))).toBeNull();
    expect(validateCommand({ op: 'move', table: 'areas', id: 'x', parent_id: 'p' })?.code).toBe(
      'missing_value',
    );
    expect(
      validateCommand({ op: 'move', table: 'views', id: 'x', parent_id: 'p', position: 'a0' })
        ?.code,
    ).toBe('unknown_column');
  });

  test('move: parent_id absent keeps the parent, an id nests, null goes top-level', () => {
    expect(parentOf(apply(world, moveArea('sub', 'a5')), 'sub')).toBe('top');
    const nested = apply(world, moveArea('other', 'a1', { parent_id: 'top' }));
    expect(nested.areas.other).toMatchObject({ parent_id: 'top', position: 'a1', updated_at: NOW });
    const top = apply(world, moveArea('sub', 'a9', { parent_id: null }));
    expect(top.areas.sub).toMatchObject({ parent_id: null, position: 'a9' });
  });

  test('move under a missing parent, a sub-area, or a Trash parent is a no-op', () => {
    for (const parent of ['nope', 'sub', 'gone', 'gone-sub']) {
      expect(apply(world, moveArea('other', 'a5', { parent_id: parent }))).toEqual(world);
    }
  });

  test('area_too_deep: an area with live sub-areas cannot nest; a deleted sub-area does not pin', () => {
    expect(apply(world, moveArea('top', 'a5', { parent_id: 'other' }))).toEqual(world);
    const pinned = apply(world, { op: 'delete', table: 'areas', id: 'sub' });
    expect(parentOf(apply(pinned, moveArea('top', 'a5', { parent_id: 'other' })), 'top')).toBe(
      'other',
    );
  });

  test('moving to the top level always applies, even from under a Trash parent', () => {
    const next = apply(world, moveArea('gone-sub', 'a7', { parent_id: null }));
    expect(next.areas['gone-sub']).toMatchObject({ parent_id: null, position: 'a7' });
  });

  test('restore of a sub-area under a live parent keeps its placement', () => {
    const t = apply(world, { op: 'delete', table: 'areas', id: 'sub' });
    expect(apply(t, { op: 'restore', table: 'areas', id: 'sub' }).areas.sub).toMatchObject({
      parent_id: 'top',
      position: 'a0',
      deleted_at: null,
    });
  });

  test('restore_to_top_level: parent in Trash, or parent now a sub-area', () => {
    const inTrash = apply(world, { op: 'delete', table: 'areas', id: 'gone-sub' });
    // Appended after the last top-level area, deleted ones included.
    expect(
      apply(inTrash, { op: 'restore', table: 'areas', id: 'gone-sub' }).areas['gone-sub'],
    ).toMatchObject({ parent_id: null, position: 'a3', deleted_at: null });

    // sub is deleted; its parent `top` then nests under `other`, so `sub` cannot return under it.
    let t = apply(world, { op: 'delete', table: 'areas', id: 'sub' });
    t = apply(t, moveArea('top', 'a5', { parent_id: 'other' }));
    expect(parentOf(t, 'top')).toBe('other');
    expect(apply(t, { op: 'restore', table: 'areas', id: 'sub' }).areas.sub).toMatchObject({
      parent_id: null,
      position: 'a3',
    });
  });

  test('items inherit Trash from their root area’s parent area', () => {
    const t = tables({
      areas: [area('p', { deleted_at: T0 }), area('s', { parent_id: 'p' }), area('ok')],
      items: [item('x', { area_id: 's', deleted_at: T0 })],
    });
    // put and move into a sub-area of a deleted area land in / stay out of it: placement_trashed.
    const created = apply(t, {
      op: 'put',
      table: 'items',
      id: 'new',
      values: { title: 'n', area_id: 's' },
    });
    expect(created.items.new).toMatchObject({ area_id: null, parent_id: null });
    const moved = apply(
      tables({ areas: Object.values(t.areas), items: [item('m', { area_id: 'ok' })] }),
      { op: 'move', table: 'items', id: 'm', parent_id: null, area_id: 's' },
    );
    expect(moved.items.m?.area_id).toBe('ok');
    // restore_to_inbox
    expect(apply(t, { op: 'restore', table: 'items', id: 'x' }).items.x).toMatchObject({
      area_id: null,
      deleted_at: null,
    });
  });

  test('appendPosition for areas takes the siblings under one parent', () => {
    expect(appendPosition(world, 'areas')).toBe('a3');
    expect(appendPosition(world, 'areas', { parent_id: 'top', area_id: null })).toBe('a1');
    expect(appendPosition(world, 'areas', { parent_id: 'other', area_id: null })).toBe('a0');
    expect(appendPosition(world, 'areas', { parent_id: null, area_id: null }, 'gone')).toBe('a2');
  });
});
