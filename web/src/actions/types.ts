// Action layer types: the target, arguments, and result of every registry action (contract §10).
import type { AreaIconId, ColorId, Command } from '../contract.ts';
import type { Placement, Tables } from '../model/tree.ts';

/** Entity types a target names; every item is a `task`. */
export type EntityType = 'area' | 'task' | 'person';

/** An existing row an action operates on. */
export interface EntityRef {
  type: EntityType;
  id: string;
}

/**
 * Where `area.create` puts the new area: under the top-level area `parent_id` (omitted or null =
 * a top-level area), right after the sibling `after` (outliner Enter), else last among them.
 */
export interface AreaCreateTarget {
  after?: string;
  parent_id?: string | null;
}

/**
 * Where `task.create` puts the new task: a placement as in a `move` command (`parent_id` set =
 * child of that item; else a root in `area_id`, null = Inbox), right after the non-trashed sibling
 * `after` (outliner Enter), else last.
 */
export interface ItemCreateTarget extends Placement {
  after?: string;
}

/** Columns a task can be created with; omitted ones take the server defaults. */
export interface ItemCreateArgs {
  title: string;
  body?: string;
  status?: 'open' | 'backlog';
  /** Calendar day, YYYY-MM-DD. */
  date?: string | null;
  assignee_id?: string | null;
}

/** `reorder` destinations among the non-trashed siblings; `up` / `down` swap with a neighbour. */
export type ReorderArgs =
  | { to: 'up' | 'down' | 'first' | 'last' }
  | { to: 'before' | 'after'; id: string };

/** Arguments of actions that take none: pass `{}`. */
export type NoArgs = Record<string, never>;

/** Target and argument shapes per registry action id. */
export interface ActionSignatures {
  'area.create': {
    target: AreaCreateTarget;
    args: { name: string; body?: string; color?: ColorId | null; icon?: AreaIconId | null };
  };
  'task.create': { target: ItemCreateTarget; args: ItemCreateArgs };
  'person.create': { target: null; args: { name: string } };
  /** `text` becomes `name` (areas, people) or `title` (items). */
  rename: { target: EntityRef; args: { text: string } };
  delete: { target: EntityRef; args: NoArgs };
  restore: { target: EntityRef; args: NoArgs };
  'note.edit': { target: EntityRef; args: { body: string } };
  open: { target: EntityRef; args: NoArgs };
  reorder: { target: EntityRef; args: ReorderArgs };
  'color.set': { target: EntityRef; args: { color: ColorId | null } };
  'icon.set': { target: EntityRef; args: { icon: AreaIconId | null } };
  /** `avatar` is the cropped photo as a data URL (contract.json → avatar). */
  'avatar.set': { target: EntityRef; args: { avatar: string } };
  'avatar.clear': { target: EntityRef; args: NoArgs };
  'date.set': { target: EntityRef; args: { date: string } };
  'date.clear': { target: EntityRef; args: NoArgs };
  'assignee.set': { target: EntityRef; args: { assignee_id: string } };
  'assignee.clear': { target: EntityRef; args: NoArgs };
  complete: { target: EntityRef; args: NoArgs };
  reopen: { target: EntityRef; args: NoArgs };
  'backlog.send': { target: EntityRef; args: NoArgs };
  'backlog.restore': { target: EntityRef; args: NoArgs };
  /** `area_id` null = Inbox. */
  'area.move': { target: EntityRef; args: { area_id: string | null } };
  /** `parent_id` null = a top-level area (the end of the top level); else a sub-area of it. */
  'area.nest': { target: EntityRef; args: { parent_id: string | null } };
  indent: { target: EntityRef; args: NoArgs };
  outdent: { target: EntityRef; args: NoArgs };
  'move.under': { target: EntityRef; args: { parent_id: string } };
  /** The new task goes right after the non-trashed child `after`, else last. */
  'child.add': { target: EntityRef; args: { title: string; after?: string } };
}

/** A registry action id (`contract.json` → `actions[].id`). */
export type ActionId = keyof ActionSignatures;
/** Actions that create a row; their target is a placement, not an existing row. */
export type CreateActionId = 'area.create' | 'task.create' | 'person.create';
/** Actions on an existing row, targeted by {@link EntityRef}. */
export type EntityActionId = Exclude<ActionId, CreateActionId>;

export type TargetOf<A extends ActionId> = ActionSignatures[A]['target'];
export type ArgsOf<A extends ActionId> = ActionSignatures[A]['args'];

/** What a planner reads: the visible tables (server rows plus pending commands) and an id source. */
export interface PlanContext {
  tables: Tables;
  /** Ids for created rows (browser: `crypto.randomUUID()`). */
  newId: () => string;
}

/** Commands to send now, and the commands that undo them (contract §11). */
export interface CommandPlan {
  ok: true;
  kind: 'commands';
  /** In send order; contract commands without `client_seq`. */
  commands: Command[];
  /** Inverse of `commands`, computed from the pre-action state, in reverse order. */
  undo: Command[];
}

/** `open`: no commands; the client focuses this row's view. */
export interface NavigatePlan {
  ok: true;
  kind: 'navigate';
  target: EntityRef;
}

export type NotApplicableReason =
  /** The target row is not in the tables. */
  | 'missing'
  /** The action does not apply to this entity type. */
  | 'wrong_type'
  /** A root-task-only action on a nested task. */
  | 'not_root'
  /** The row is in Trash; only `restore` applies, and only to rows deleted themselves. */
  | 'in_trash'
  /** `restore` of a row that is not itself deleted. */
  | 'not_deleted'
  /** `complete`, `reopen`, `backlog.send`, or `backlog.restore` from the wrong status. */
  | 'status'
  /** `date.clear` / `assignee.clear` / `avatar.clear` with nothing set. */
  | 'unset'
  /** `reorder` without another non-trashed sibling (areas: under the same parent). */
  | 'no_siblings'
  /** `indent` of a first non-trashed sibling. */
  | 'no_previous_sibling'
  /** `outdent` of a root. */
  | 'no_parent'
  /** `area.move`, `area.nest`, `move.under`, or `assignee.set` with no destination to choose. */
  | 'no_target'
  /** A `before` / `after` row that is not a non-trashed sibling. */
  | 'not_sibling'
  /** The arguments leave the row as it is. */
  | 'no_change'
  /** `move.under` the item itself or one of its descendants. */
  | 'cycle'
  /** An area nested under a sub-area or itself, or one with sub-areas nested under an area. */
  | 'too_deep'
  /** A referenced parent, area, or person is not in the tables. */
  | 'target_missing'
  /** A referenced parent, area, or person is in Trash. */
  | 'target_in_trash'
  /** A create placement the server would reject: parent and area both set. */
  | 'invalid_placement'
  /** A malformed argument value (a `date` that is not a real YYYY-MM-DD day, a bad photo). */
  | 'invalid_value';

export interface NotApplicable {
  ok: false;
  reason: NotApplicableReason;
}

export type Applicability = { ok: true } | NotApplicable;

/** What a successful plan of action `A` is. */
export type PlanOf<A extends ActionId> = A extends 'open' ? NavigatePlan : CommandPlan;

/** The applicability predicate and planner of one action. */
export interface ActionHandler<A extends ActionId> {
  /**
   * Whether the action applies to `target` in the current state. Without `args` this checks the
   * target alone (what the palette and touch menu list); with `args` it checks the concrete request
   * exactly as {@link ActionHandler.plan} would.
   */
  applies(tables: Tables, target: TargetOf<A>, args?: ArgsOf<A>): Applicability;
  plan(ctx: PlanContext, target: TargetOf<A>, args: ArgsOf<A>): PlanOf<A> | NotApplicable;
}
