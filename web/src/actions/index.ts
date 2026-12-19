/**
 * The action layer: the single place that turns a user intent into contract commands (contract
 * §10) and their undo (§11). The palette, keyboard shortcuts, the touch row menu, and the CLI all
 * map onto these actions. Pure TypeScript over the client's `Tables`; no Solid, no DOM.
 *
 * - {@link applicableActions} lists the actions a row offers; {@link checkAction} says whether one
 *   applies (and why not) to a target, optionally with concrete arguments.
 * - {@link planAction} turns an action into the commands to send and their inverse, or a navigation
 *   target for `open`. Creates take their ids from {@link PlanContext.newId}.
 * - {@link areaNestTargets} lists the top-level areas an area can nest under (`area.nest`).
 * - {@link invertCommands} computes §11 inverses for client-side writes that are not registry
 *   actions (view editing, conflict dismissal).
 * - The undo stack ({@link createUndoStack}, {@link pushUndo}, {@link popUndo}) is the one undo
 *   mechanism behind Mod+Z and the undo toast.
 * - {@link keyAt} computes a sibling key (re-spacing neighbours when needed) for orderings outside
 *   the registry, such as reordering saved views.
 *
 * @module
 */
export {
  ACTION_HANDLERS,
  applicableActions,
  areaNestTargets,
  checkAction,
  isActionId,
  moveUnderTargets,
  planAction,
} from './handlers.ts';
export type {
  ActionHandler,
  ActionId,
  ActionSignatures,
  Applicability,
  AreaCreateTarget,
  ArgsOf,
  CommandPlan,
  CreateActionId,
  EntityActionId,
  EntityRef,
  EntityType,
  ItemCreateArgs,
  ItemCreateTarget,
  NavigatePlan,
  NoArgs,
  NotApplicable,
  NotApplicableReason,
  PlanContext,
  PlanOf,
  ReorderArgs,
  TargetOf,
} from './types.ts';
export { keyAt, type Keyed, type Slot } from './positions.ts';
export {
  DEFAULT_UNDO_LIMIT,
  clearUndo,
  createUndoStack,
  invertCommands,
  peekUndo,
  popUndo,
  pushUndo,
} from './undo.ts';
export type { UndoEntry, UndoStack } from './undo.ts';
