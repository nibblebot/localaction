// One applicability predicate and one planner per registry action (contract §10): a user intent
// in, contract commands and their §11 inverse out. Every create, move, and reorder sends explicit
// positions so the optimistic copy and the server agree on sibling order.
import {
  ACTIONS,
  type ActionDef,
  type Area,
  type Command,
  type Item,
  type Person,
  type TableName,
  type Values,
} from '../contract.ts';
import { isValidAvatar } from '../sync/schema.ts';
import {
  isAreaInTrash,
  isItemInTrash,
  isSelfOrDescendant,
  type Placement,
  type Tables,
} from '../model/tree.ts';
import {
  insertionIndex,
  keyAt,
  liveAreas,
  liveSiblings,
  placementOf,
  type Keyed,
} from './positions.ts';
import type {
  ActionHandler,
  ActionId,
  Applicability,
  ArgsOf,
  CommandPlan,
  CreateActionId,
  EntityActionId,
  EntityRef,
  ItemCreateArgs,
  ItemCreateTarget,
  NavigatePlan,
  NotApplicable,
  NotApplicableReason,
  PlanContext,
  PlanOf,
  ReorderArgs,
  TargetOf,
} from './types.ts';
import { invertCommands } from './undo.ts';

type Subject =
  | { ok: true; table: 'areas'; row: Area }
  | { ok: true; table: 'items'; row: Item }
  | { ok: true; table: 'people'; row: Person };

type Reason = NotApplicableReason | null;
type Result = Applicability | CommandPlan | NavigatePlan;

const OK: Applicability = { ok: true };
const no = (reason: NotApplicableReason): NotApplicable => ({ ok: false, reason });

const DEFS: ReadonlyMap<string, ActionDef> = new Map(ACTIONS.map((def) => [def.id, def] as const));

const CREATE_IDS: Record<CreateActionId, true> = {
  'area.create': true,
  'task.create': true,
  'person.create': true,
};

function commandPlan(tables: Tables, commands: Command[]): CommandPlan {
  return { ok: true, kind: 'commands', commands, undo: invertCommands(tables, commands) };
}

/** A `patch` of the columns whose value changes; `no_change` when none does. */
function patchPlan(
  tables: Tables,
  table: TableName,
  row: { id: string },
  values: Values,
): CommandPlan | NotApplicable {
  const current = row as Record<string, unknown>;
  const changed = Object.entries(values).filter(([key, value]) => !Object.is(current[key], value));
  if (changed.length === 0) return no('no_change');
  return commandPlan(tables, [
    { op: 'patch', table, id: row.id, values: Object.fromEntries(changed) },
  ]);
}

function itemMoves(placement: Placement, rows: readonly Keyed[]): Command[] {
  return rows.map((r): Command => ({
    op: 'move',
    table: 'items',
    id: r.id,
    parent_id: placement.parent_id,
    area_id: placement.area_id,
    position: r.position,
  }));
}

/** Position-only moves: each area keeps its parent. */
function areaMoves(rows: readonly Keyed[]): Command[] {
  return rows.map((r): Command => ({ op: 'move', table: 'areas', id: r.id, position: r.position }));
}

/** True when a non-deleted area names `id` as its parent. */
function hasLiveSubAreas(tables: Tables, id: string): boolean {
  return Object.values(tables.areas).some((a) => a.parent_id === id && a.deleted_at === null);
}

/** Moves item `id` into `placement` at `index` of `ordered`, plus any re-spacing moves. */
function placeItem(
  tables: Tables,
  id: string,
  placement: Placement,
  ordered: readonly Keyed[],
  index: number,
): CommandPlan {
  const slot = keyAt(ordered, index);
  return commandPlan(
    tables,
    itemMoves(placement, [{ id, position: slot.position }, ...slot.respace]),
  );
}

/** Moves `item` to the end of `placement`'s non-trashed siblings. */
function appendItem(tables: Tables, item: Item, placement: Placement): CommandPlan {
  const ordered = liveSiblings(tables.items, placement, item.id);
  return placeItem(tables, item.id, placement, ordered, ordered.length);
}

function isCalendarDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function areaReason(tables: Tables, id: string): Reason {
  const area = tables.areas[id];
  if (!area) return 'target_missing';
  return isAreaInTrash(tables.areas, area) ? 'target_in_trash' : null;
}

function personReason(tables: Tables, id: string): Reason {
  const person = tables.people[id];
  if (!person) return 'target_missing';
  return person.deleted_at === null ? null : 'target_in_trash';
}

function placementReason(tables: Tables, placement: Placement): Reason {
  if (placement.parent_id === null) {
    return placement.area_id === null ? null : areaReason(tables, placement.area_id);
  }
  if (placement.area_id !== null) return 'invalid_placement';
  const parent = tables.items[placement.parent_id];
  if (!parent) return 'target_missing';
  return isItemInTrash(tables, parent) ? 'target_in_trash' : null;
}

/** A `put` of a new item after sibling `after` (or last) in a placement already checked. */
function planItemPut(
  ctx: PlanContext,
  placement: Placement,
  after: string | undefined,
  fields: ItemCreateArgs,
): CommandPlan | NotApplicable {
  const ordered = liveSiblings(ctx.tables.items, placement);
  const index = insertionIndex(ordered, after);
  if (index === null) return no('not_sibling');
  if (fields.date !== undefined && fields.date !== null && !isCalendarDate(fields.date)) {
    return no('invalid_value');
  }
  if (fields.assignee_id !== undefined && fields.assignee_id !== null) {
    const reason = personReason(ctx.tables, fields.assignee_id);
    if (reason) return no(reason);
  }
  const slot = keyAt(ordered, index);
  const values: Values = {
    title: fields.title,
    parent_id: placement.parent_id,
    area_id: placement.area_id,
    position: slot.position,
  };
  for (const key of ['body', 'status', 'date', 'assignee_id'] as const) {
    if (fields[key] !== undefined) values[key] = fields[key];
  }
  return commandPlan(ctx.tables, [
    { op: 'put', table: 'items', id: ctx.newId(), values },
    ...itemMoves(placement, slot.respace),
  ]);
}

function checkItemCreate(tables: Tables, target: ItemCreateTarget): Reason {
  const placement = { parent_id: target.parent_id, area_id: target.area_id };
  const reason = placementReason(tables, placement);
  if (reason) return reason;
  return insertionIndex(liveSiblings(tables.items, placement), target.after) === null
    ? 'not_sibling'
    : null;
}

function resolve(tables: Tables, ref: EntityRef): Subject | null {
  if (ref.type === 'area') {
    const row = tables.areas[ref.id];
    return row ? { ok: true, table: 'areas', row } : null;
  }
  if (ref.type === 'person') {
    const row = tables.people[ref.id];
    return row ? { ok: true, table: 'people', row } : null;
  }
  const row = tables.items[ref.id];
  return row ? { ok: true, table: 'items', row } : null;
}

/** Resolves an entity target and applies the checks every entity action shares. */
function subjectFor(tables: Tables, id: EntityActionId, ref: EntityRef): Subject | NotApplicable {
  const s = resolve(tables, ref);
  if (!s) return no('missing');
  const appliesTo = DEFS.get(id)?.applies_to ?? [];
  if (!appliesTo.includes(ref.type)) {
    if (ref.type !== 'task' || !appliesTo.includes('root_task')) return no('wrong_type');
    if (s.table === 'items' && s.row.parent_id !== null) return no('not_root');
  }
  if (id === 'restore') return s.row.deleted_at === null ? no('not_deleted') : s;
  const trashed =
    s.table === 'items'
      ? isItemInTrash(tables, s.row)
      : s.table === 'areas'
        ? isAreaInTrash(tables.areas, s.row)
        : s.row.deleted_at !== null;
  return trashed ? no('in_trash') : s;
}

function refOf(s: Subject): EntityRef {
  switch (s.table) {
    case 'areas':
      return { type: 'area', id: s.row.id };
    case 'people':
      return { type: 'person', id: s.row.id };
    case 'items':
      return { type: 'task', id: s.row.id };
  }
}

const anyRow = (s: Subject): Subject => s;
const itemRow = (s: Subject): Item | null => (s.table === 'items' ? s.row : null);
const areaRow = (s: Subject): Area | null => (s.table === 'areas' ? s.row : null);
const personRow = (s: Subject): Person | null => (s.table === 'people' ? s.row : null);

interface EntityHooks<A extends EntityActionId, R> {
  /** Target-only state checks beyond the registry type and Trash. */
  check?: (tables: Tables, row: R) => Reason;
  /** Argument checks and the commands; runs only after the target checks pass. */
  plan: (ctx: PlanContext, row: R, args: ArgsOf<A>) => PlanOf<A> | NotApplicable;
}

/** An action from a target check and a planner; `applies` with args is a dry run of the planner. */
function handler<A extends ActionId>(
  check: (tables: Tables, target: TargetOf<A>) => Applicability,
  plan: (ctx: PlanContext, target: TargetOf<A>, args: ArgsOf<A>) => PlanOf<A> | NotApplicable,
): ActionHandler<A> {
  return {
    plan,
    applies(tables, target, args) {
      // The dry run's plan, placeholder id included, is discarded.
      const result: Result =
        args === undefined
          ? check(tables, target)
          : plan({ tables, newId: () => 'dry-run' }, target, args);
      return result.ok ? OK : result;
    },
  };
}

function onEntity<A extends EntityActionId, R>(
  id: A,
  narrow: (s: Subject) => R | null,
  hooks: EntityHooks<A, R>,
): ActionHandler<A> {
  const target = (tables: Tables, ref: EntityRef): { ok: true; row: R } | NotApplicable => {
    const s = subjectFor(tables, id, ref);
    if (!s.ok) return s;
    const row = narrow(s);
    if (row === null) return no('wrong_type');
    const reason = hooks.check?.(tables, row) ?? null;
    return reason === null ? { ok: true, row } : no(reason);
  };
  return handler<A>(
    (tables, ref) => {
      const t = target(tables, ref);
      return t.ok ? OK : t;
    },
    (ctx, ref, args) => {
      const t = target(ctx.tables, ref);
      return t.ok ? hooks.plan(ctx, t.row, args) : t;
    },
  );
}

function onCreate<A extends CreateActionId>(
  check: (tables: Tables, target: TargetOf<A>) => Reason,
  build: (ctx: PlanContext, target: TargetOf<A>, args: ArgsOf<A>) => PlanOf<A> | NotApplicable,
): ActionHandler<A> {
  return handler<A>(
    (tables, target) => {
      const reason = check(tables, target);
      return reason === null ? OK : no(reason);
    },
    (ctx, target, args) => {
      const reason = check(ctx.tables, target);
      return reason === null ? build(ctx, target, args) : no(reason);
    },
  );
}

/** Non-trashed siblings of an area (same parent) or item, itself included, in sibling order. */
function orderOf(tables: Tables, s: Subject): Keyed[] {
  if (s.table === 'items') return liveSiblings(tables.items, placementOf(s.row));
  if (s.table === 'areas') return liveAreas(tables.areas, s.row.parent_id);
  return [];
}

/**
 * Final index among the other siblings for a row now at `from` (may fall outside them at an edge);
 * null when the `before` / `after` row is not one of them.
 */
function reorderIndex(from: number, others: readonly Keyed[], args: ReorderArgs): number | null {
  switch (args.to) {
    case 'up':
      return from - 1;
    case 'down':
      return from + 1;
    case 'first':
      return 0;
    case 'last':
      return others.length;
    case 'before':
    case 'after': {
      const at = others.findIndex((r) => r.id === args.id);
      if (at < 0) return null;
      return args.to === 'before' ? at : at + 1;
    }
  }
}

function planReorder(ctx: PlanContext, s: Subject, args: ReorderArgs): CommandPlan | NotApplicable {
  const ordered = orderOf(ctx.tables, s);
  const from = ordered.findIndex((r) => r.id === s.row.id);
  const others = ordered.filter((r) => r.id !== s.row.id);
  const to = reorderIndex(from, others, args);
  if (to === null) return no('not_sibling');
  if (to < 0 || to > others.length || to === from) return no('no_change');
  if (s.table === 'items') return placeItem(ctx.tables, s.row.id, placementOf(s.row), others, to);
  const slot = keyAt(others, to);
  return commandPlan(
    ctx.tables,
    areaMoves([{ id: s.row.id, position: slot.position }, ...slot.respace]),
  );
}

function previousSibling(tables: Tables, item: Item): Item | undefined {
  const ordered = liveSiblings(tables.items, placementOf(item));
  return ordered[ordered.findIndex((i) => i.id === item.id) - 1];
}

function canMoveUnder(tables: Tables, item: Item, dest: Item): boolean {
  return (
    item.parent_id !== dest.id &&
    !isSelfOrDescendant(tables.items, dest.id, item.id) &&
    !isItemInTrash(tables, dest)
  );
}

function statusPatch(
  id: 'complete' | 'reopen' | 'backlog.send' | 'backlog.restore',
  from: (status: Item['status']) => boolean,
  to: Item['status'],
): ActionHandler<typeof id> {
  return onEntity(id, itemRow, {
    check: (_tables, item) => (from(item.status) ? null : 'status'),
    plan: (ctx, item) => patchPlan(ctx.tables, 'items', item, { status: to }),
  });
}

/**
 * The applicability predicate (`applies`) and planner (`plan`) of every registry action. Prefer
 * {@link checkAction} and {@link planAction}, which dispatch by id.
 */
export const ACTION_HANDLERS: { readonly [A in ActionId]: ActionHandler<A> } = {
  'area.create': onCreate<'area.create'>(
    (tables, target) => {
      const parentId = target.parent_id ?? null;
      if (parentId !== null) {
        // A new area goes under a live top-level area only.
        const parent = tables.areas[parentId];
        if (!parent) return 'target_missing';
        if (isAreaInTrash(tables.areas, parent)) return 'target_in_trash';
        if (parent.parent_id !== null) return 'too_deep';
      }
      return insertionIndex(liveAreas(tables.areas, parentId), target.after) === null
        ? 'not_sibling'
        : null;
    },
    (ctx, target, args) => {
      const parentId = target.parent_id ?? null;
      const ordered = liveAreas(ctx.tables.areas, parentId);
      const index = insertionIndex(ordered, target.after);
      if (index === null) return no('not_sibling');
      const slot = keyAt(ordered, index);
      const values: Values = { name: args.name, position: slot.position };
      if (parentId !== null) values.parent_id = parentId;
      if (args.body !== undefined) values.body = args.body;
      if (args.color !== undefined) values.color = args.color;
      if (args.icon !== undefined) values.icon = args.icon;
      return commandPlan(ctx.tables, [
        { op: 'put', table: 'areas', id: ctx.newId(), values },
        ...areaMoves(slot.respace),
      ]);
    },
  ),
  'task.create': onCreate<'task.create'>(
    (tables, target) => checkItemCreate(tables, target),
    (ctx, target, args) =>
      planItemPut(
        ctx,
        { parent_id: target.parent_id, area_id: target.area_id },
        target.after,
        args,
      ),
  ),
  'person.create': onCreate<'person.create'>(
    () => null,
    (ctx, _target, args) =>
      commandPlan(ctx.tables, [
        { op: 'put', table: 'people', id: ctx.newId(), values: { name: args.name } },
      ]),
  ),
  rename: onEntity('rename', anyRow, {
    plan: (ctx, s, { text }) =>
      patchPlan(ctx.tables, s.table, s.row, s.table === 'items' ? { title: text } : { name: text }),
  }),
  delete: onEntity('delete', anyRow, {
    plan: (ctx, s) => commandPlan(ctx.tables, [{ op: 'delete', table: s.table, id: s.row.id }]),
  }),
  restore: onEntity('restore', anyRow, {
    plan: (ctx, s) => commandPlan(ctx.tables, [{ op: 'restore', table: s.table, id: s.row.id }]),
  }),
  'note.edit': onEntity('note.edit', anyRow, {
    plan: (ctx, s, { body }) => patchPlan(ctx.tables, s.table, s.row, { body }),
  }),
  open: onEntity('open', anyRow, {
    plan: (_ctx, s) => ({ ok: true, kind: 'navigate', target: refOf(s) }),
  }),
  reorder: onEntity('reorder', anyRow, {
    check: (tables, s) => (orderOf(tables, s).length < 2 ? 'no_siblings' : null),
    plan: planReorder,
  }),
  'color.set': onEntity('color.set', areaRow, {
    plan: (ctx, area, { color }) => patchPlan(ctx.tables, 'areas', area, { color }),
  }),
  'icon.set': onEntity('icon.set', areaRow, {
    plan: (ctx, area, { icon }) => patchPlan(ctx.tables, 'areas', area, { icon }),
  }),
  'avatar.set': onEntity('avatar.set', personRow, {
    plan: (ctx, person, { avatar }) =>
      isValidAvatar(avatar)
        ? patchPlan(ctx.tables, 'people', person, { avatar })
        : no('invalid_value'),
  }),
  'avatar.clear': onEntity('avatar.clear', personRow, {
    check: (_tables, person) => (person.avatar === null ? 'unset' : null),
    plan: (ctx, person) => patchPlan(ctx.tables, 'people', person, { avatar: null }),
  }),
  'date.set': onEntity('date.set', itemRow, {
    plan: (ctx, item, { date }) =>
      isCalendarDate(date) ? patchPlan(ctx.tables, 'items', item, { date }) : no('invalid_value'),
  }),
  'date.clear': onEntity('date.clear', itemRow, {
    check: (_tables, item) => (item.date === null ? 'unset' : null),
    plan: (ctx, item) => patchPlan(ctx.tables, 'items', item, { date: null }),
  }),
  'assignee.set': onEntity('assignee.set', itemRow, {
    check: (tables, item) =>
      Object.values(tables.people).some((p) => p.deleted_at === null && p.id !== item.assignee_id)
        ? null
        : 'no_target',
    plan: (ctx, item, { assignee_id }) => {
      const reason = personReason(ctx.tables, assignee_id);
      return reason ? no(reason) : patchPlan(ctx.tables, 'items', item, { assignee_id });
    },
  }),
  'assignee.clear': onEntity('assignee.clear', itemRow, {
    check: (_tables, item) => (item.assignee_id === null ? 'unset' : null),
    plan: (ctx, item) => patchPlan(ctx.tables, 'items', item, { assignee_id: null }),
  }),
  complete: statusPatch('complete', (status) => status !== 'done', 'done'),
  reopen: statusPatch('reopen', (status) => status === 'done', 'open'),
  'backlog.send': statusPatch('backlog.send', (status) => status === 'open', 'backlog'),
  'backlog.restore': statusPatch('backlog.restore', (status) => status === 'backlog', 'open'),
  'area.move': onEntity('area.move', itemRow, {
    check: (tables, item) =>
      item.area_id !== null ||
      Object.values(tables.areas).some((a) => !isAreaInTrash(tables.areas, a))
        ? null
        : 'no_target',
    plan: (ctx, item, { area_id }) => {
      if (area_id === item.area_id) return no('no_change');
      const reason = area_id === null ? null : areaReason(ctx.tables, area_id);
      return reason ? no(reason) : appendItem(ctx.tables, item, { parent_id: null, area_id });
    },
  }),
  'area.nest': onEntity('area.nest', areaRow, {
    check: (tables, area) => {
      if (hasLiveSubAreas(tables, area.id)) return 'too_deep';
      return area.parent_id !== null || areaNestTargets(tables, area.id).length > 0
        ? null
        : 'no_target';
    },
    plan: (ctx, area, { parent_id }) => {
      const t = ctx.tables;
      if (parent_id === area.parent_id) return no('no_change');
      if (parent_id !== null) {
        const parent = t.areas[parent_id];
        if (!parent) return no('target_missing');
        if (parent.id === area.id || parent.parent_id !== null || hasLiveSubAreas(t, area.id)) {
          return no('too_deep');
        }
        if (isAreaInTrash(t.areas, parent)) return no('target_in_trash');
      }
      const ordered = liveAreas(t.areas, parent_id, area.id);
      const slot = keyAt(ordered, ordered.length);
      return commandPlan(t, [
        { op: 'move', table: 'areas', id: area.id, parent_id, position: slot.position },
        ...areaMoves(slot.respace),
      ]);
    },
  }),
  indent: onEntity('indent', itemRow, {
    check: (tables, item) => (previousSibling(tables, item) ? null : 'no_previous_sibling'),
    plan: (ctx, item) => {
      const previous = previousSibling(ctx.tables, item);
      if (!previous) return no('no_previous_sibling');
      return appendItem(ctx.tables, item, { parent_id: previous.id, area_id: null });
    },
  }),
  outdent: onEntity('outdent', itemRow, {
    check: (tables, item) => {
      if (item.parent_id === null) return 'no_parent';
      return tables.items[item.parent_id] ? null : 'target_missing';
    },
    plan: (ctx, item) => {
      const parent = item.parent_id === null ? undefined : ctx.tables.items[item.parent_id];
      if (!parent) return no('no_parent');
      const placement = placementOf(parent);
      const ordered = liveSiblings(ctx.tables.items, placement, item.id);
      const index = ordered.findIndex((i) => i.id === parent.id) + 1;
      return placeItem(ctx.tables, item.id, placement, ordered, index);
    },
  }),
  'move.under': onEntity('move.under', itemRow, {
    check: (tables, item) =>
      Object.values(tables.items).some((dest) => canMoveUnder(tables, item, dest))
        ? null
        : 'no_target',
    plan: (ctx, item, { parent_id }) => {
      const dest = ctx.tables.items[parent_id];
      if (!dest) return no('target_missing');
      if (isSelfOrDescendant(ctx.tables.items, dest.id, item.id)) return no('cycle');
      if (isItemInTrash(ctx.tables, dest)) return no('target_in_trash');
      if (item.parent_id === dest.id) return no('no_change');
      return appendItem(ctx.tables, item, { parent_id: dest.id, area_id: null });
    },
  }),
  'child.add': onEntity('child.add', itemRow, {
    plan: (ctx, item, { title, after }) =>
      planItemPut(ctx, { parent_id: item.id, area_id: null }, after, { title }),
  }),
};

/** True when `id` names a registry action this layer implements. */
export function isActionId(id: string): id is ActionId {
  return Object.hasOwn(ACTION_HANDLERS, id);
}

/** Entity actions in registry order: the order the palette and the touch menu list them in. */
const ENTITY_ACTION_IDS: readonly EntityActionId[] = ACTIONS.map((def) => def.id).filter(
  (id): id is EntityActionId => isActionId(id) && !Object.hasOwn(CREATE_IDS, id),
);

/**
 * Whether action `id` applies to `target`. Without `args`, checks the target against the action
 * table and current state; with `args`, checks the concrete request exactly as {@link planAction}.
 */
export function checkAction<A extends ActionId>(
  tables: Tables,
  id: A,
  target: TargetOf<A>,
  args?: ArgsOf<A>,
): Applicability {
  const handler: ActionHandler<A> = ACTION_HANDLERS[id];
  return handler.applies(tables, target, args);
}

/**
 * Plans action `id`: the commands to send and their undo, a navigation target for `open`, or why
 * the action does not apply. Pure; never mutates `ctx.tables`.
 */
export function planAction<A extends ActionId>(
  ctx: PlanContext,
  id: A,
  target: TargetOf<A>,
  args: ArgsOf<A>,
): PlanOf<A> | NotApplicable {
  const handler: ActionHandler<A> = ACTION_HANDLERS[id];
  return handler.plan(ctx, target, args);
}

/** The entity actions that apply to a row, in registry order (palette and touch row menu). */
export function applicableActions(tables: Tables, ref: EntityRef): EntityActionId[] {
  return ENTITY_ACTION_IDS.filter((id) => checkAction(tables, id, ref).ok);
}

/**
 * Live top-level areas that area `areaId` can nest under: not itself and not its current parent.
 * Empty when the area is missing, in Trash, or has live sub-areas of its own (it would go three
 * levels deep).
 */
export function areaNestTargets(tables: Tables, areaId: string): Area[] {
  const area = tables.areas[areaId];
  if (!area || isAreaInTrash(tables.areas, area) || hasLiveSubAreas(tables, areaId)) return [];
  return liveAreas(tables.areas, null).filter((a) => a.id !== areaId && a.id !== area.parent_id);
}

/**
 * Valid `move.under` destinations for task `taskId`: non-trashed items that are not the task, its
 * descendants (no cycles), or its current parent. Empty when the task cannot move at all.
 */
export function moveUnderTargets(tables: Tables, taskId: string): Item[] {
  const item = tables.items[taskId];
  if (!item || !checkAction(tables, 'move.under', { type: 'task', id: taskId }).ok) return [];
  return Object.values(tables.items).filter((dest) => canMoveUnder(tables, item, dest));
}
