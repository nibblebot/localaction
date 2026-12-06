// The entries the row action menu and the palette list for one row: the action layer's applicable
// actions in registry order, with `reorder` split into its directions. Pure.
import {
  applicableActions,
  checkAction,
  type EntityActionId,
  type EntityRef,
  type ItemCreateTarget,
  type ReorderArgs,
} from '../actions/index.ts';
import { ACTIONS, type Item } from '../contract.ts';
import type { Tables } from '../model/tree.ts';
import { shortcutById, shortcutForAction } from './shortcuts.ts';

/** The outliner's "new row below": a project after a project root, else a task. */
export interface SiblingCreate {
  action: 'project.create' | 'task.create';
  target: ItemCreateTarget;
}

/** How to create a row right after `item`, among its siblings. */
export function siblingCreate(item: Item): SiblingCreate {
  return {
    action: item.parent_id === null && item.kind === 'project' ? 'project.create' : 'task.create',
    target:
      item.parent_id === null
        ? { parent_id: null, area_id: item.area_id, after: item.id }
        : { parent_id: item.parent_id, area_id: null, after: item.id },
  };
}

export interface ActionEntry {
  /** Unique among one row's entries. */
  key: string;
  label: string;
  /** A registry action on the row, or the create of a new row below it. */
  action: EntityActionId | SiblingCreate['action'];
  /** For `reorder`: the direction. */
  reorder?: ReorderArgs;
  /** The shortcut combo that performs it, for display. */
  combo?: string;
}

const REORDERS: readonly {
  args: ReorderArgs;
  label: string;
  shortcut?: 'move-up' | 'move-down';
}[] = [
  { args: { to: 'up' }, label: 'Move up', shortcut: 'move-up' },
  { args: { to: 'down' }, label: 'Move down', shortcut: 'move-down' },
  { args: { to: 'first' }, label: 'Move to top' },
  { args: { to: 'last' }, label: 'Move to bottom' },
];

/** Actions that ask for a value before they run; their labels end in "…". */
const PICKERS: Partial<Record<EntityActionId, true>> = {
  'note.edit': true,
  'color.set': true,
  'date.set': true,
  'assignee.set': true,
  'area.move': true,
  'move.under': true,
};

const LABEL_OF: Record<string, string> = Object.fromEntries(ACTIONS.map((a) => [a.id, a.label]));
const REGISTRY_ORDER: readonly string[] = ACTIONS.map((a) => a.id);

/**
 * The applicable actions, plus `assignee.set` when only the lack of people stops it: its picker
 * creates the person (`person.create` then `assignee.set`, one undo step).
 */
export function offeredActions(tables: Tables, ref: EntityRef): EntityActionId[] {
  const actions = applicableActions(tables, ref);
  const assign = checkAction(tables, 'assignee.set', ref);
  if (!assign.ok && assign.reason === 'no_target') {
    actions.push('assignee.set');
    actions.sort((a, b) => REGISTRY_ORDER.indexOf(a) - REGISTRY_ORDER.indexOf(b));
  }
  return actions;
}

/**
 * What a row offers: "new row below" for items, then its applicable actions in registry order
 * (contract §10), `reorder` as the directions that would move the row, each with the shortcut that
 * performs it.
 */
export function actionEntries(tables: Tables, ref: EntityRef): ActionEntry[] {
  const out: ActionEntry[] = [];
  const item = ref.type === 'project' || ref.type === 'task' ? tables.items[ref.id] : undefined;
  if (item) {
    const create = siblingCreate(item);
    if (checkAction(tables, create.action, create.target).ok) {
      out.push({
        key: 'add-below',
        label: create.action === 'project.create' ? 'New project below' : 'New task below',
        action: create.action,
        combo: shortcutById('add-below').keys[0],
      });
    }
  }
  for (const action of offeredActions(tables, ref)) {
    if (action === 'reorder') {
      for (const r of REORDERS) {
        if (!checkAction(tables, 'reorder', ref, r.args).ok) continue;
        out.push({
          key: `reorder:${r.args.to}`,
          label: r.label,
          action,
          reorder: r.args,
          combo: r.shortcut ? shortcutById(r.shortcut).keys[0] : undefined,
        });
      }
      continue;
    }
    const label = (LABEL_OF[action] ?? action).replace(/…$/, '');
    out.push({
      key: action,
      label: PICKERS[action] ? `${label}…` : label,
      action,
      combo: shortcutForAction(action)?.keys[0],
    });
  }
  return out;
}
