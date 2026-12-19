// The keyboard map: one table the dispatcher, the palette, the row menu, and the help sheet read.
// Pure: key events in, shortcut out; the shell decides the context (editing, row, header).
import type { ActionId } from '../actions/index.ts';

export type ShortcutId =
  | 'palette'
  | 'undo'
  | 'help'
  | 'query'
  | 'quick-add'
  | 'add-below'
  | 'new-task'
  | 'new-area'
  | 'new-person'
  | 'row-previous'
  | 'row-next'
  | 'row-first'
  | 'row-last'
  | 'rename'
  | 'open'
  | 'complete-toggle'
  | 'backlog-toggle'
  | 'indent'
  | 'outdent'
  | 'move-up'
  | 'move-down'
  | 'move-to'
  | 'date-set'
  | 'date-clear'
  | 'assign'
  | 'unassign'
  | 'note'
  | 'color'
  | 'icon'
  | 'avatar-clear'
  | 'child-add'
  | 'delete'
  | 'restore'
  | 'row-menu'
  | 'leave-outline';

/**
 * Where a shortcut applies:
 * - `global`: anywhere outside a text field and dialogs.
 * - `target`: on the focused outline row, or on the focused view's own area, task, or person when
 *   focus rests on the page rather than a control.
 * - `row`: only on a focused outline row (keys that mean something else on the page: Tab, Space).
 */
export type ShortcutScope = 'global' | 'target' | 'row';

export type ShortcutGroup = 'General' | 'Create' | 'Outline' | 'Edit';

export interface Shortcut {
  id: ShortcutId;
  /** Canonical combos ({@link comboOf}); the first is the one shown. */
  keys: readonly string[];
  scope: ShortcutScope;
  group: ShortcutGroup;
  /** What the help sheet says. */
  label: string;
  /** Registry actions this shortcut performs (contract §10), for the palette and the row menu. */
  actions?: readonly ActionId[];
}

export const SHORTCUTS: readonly Shortcut[] = [
  { id: 'palette', keys: ['Mod+k'], scope: 'global', group: 'General', label: 'Command palette' },
  { id: 'undo', keys: ['Mod+z'], scope: 'global', group: 'General', label: 'Undo' },
  { id: 'help', keys: ['?'], scope: 'global', group: 'General', label: 'Keyboard shortcuts' },
  { id: 'query', keys: ['/'], scope: 'global', group: 'General', label: "Edit the view's query" },
  {
    id: 'quick-add',
    keys: ['q'],
    scope: 'global',
    group: 'Create',
    label: 'Quick add to Inbox',
    actions: ['task.create'],
  },
  {
    id: 'new-task',
    keys: ['n'],
    scope: 'global',
    group: 'Create',
    label: 'New task in this view',
    actions: ['task.create'],
  },
  {
    id: 'new-area',
    keys: ['Shift+a'],
    scope: 'global',
    group: 'Create',
    label: 'New area',
    actions: ['area.create'],
  },
  {
    id: 'new-person',
    keys: ['Shift+u'],
    scope: 'global',
    group: 'Create',
    label: 'New person',
    actions: ['person.create'],
  },
  {
    id: 'add-below',
    keys: ['Shift+Enter'],
    scope: 'row',
    group: 'Create',
    label: 'New row below',
    actions: ['task.create'],
  },
  {
    id: 'child-add',
    keys: ['a'],
    scope: 'target',
    group: 'Create',
    label: 'Add a subtask',
    actions: ['child.add'],
  },
  {
    id: 'row-previous',
    keys: ['ArrowUp'],
    scope: 'target',
    group: 'Outline',
    label: 'Previous row',
  },
  { id: 'row-next', keys: ['ArrowDown'], scope: 'target', group: 'Outline', label: 'Next row' },
  { id: 'row-first', keys: ['Home'], scope: 'target', group: 'Outline', label: 'First row' },
  { id: 'row-last', keys: ['End'], scope: 'target', group: 'Outline', label: 'Last row' },
  {
    id: 'leave-outline',
    keys: ['Escape'],
    scope: 'row',
    group: 'Outline',
    label: 'Leave the outline (to the add field)',
  },
  {
    id: 'open',
    keys: ['o'],
    scope: 'target',
    group: 'Outline',
    label: 'Open as the focused view',
    actions: ['open'],
  },
  {
    id: 'indent',
    keys: ['Tab'],
    scope: 'row',
    group: 'Outline',
    label: 'Indent (where a row cannot indent, Tab moves on)',
    actions: ['indent'],
  },
  {
    id: 'outdent',
    keys: ['Shift+Tab'],
    scope: 'row',
    group: 'Outline',
    label: 'Outdent',
    actions: ['outdent'],
  },
  {
    id: 'move-up',
    keys: ['Alt+Shift+ArrowUp'],
    scope: 'target',
    group: 'Outline',
    label: 'Move up',
    actions: ['reorder'],
  },
  {
    id: 'move-down',
    keys: ['Alt+Shift+ArrowDown'],
    scope: 'target',
    group: 'Outline',
    label: 'Move down',
    actions: ['reorder'],
  },
  {
    id: 'move-to',
    keys: ['m'],
    scope: 'target',
    group: 'Outline',
    label: 'Move to an area, Inbox, under an item; nest an area…',
    actions: ['area.move', 'move.under', 'area.nest'],
  },
  {
    id: 'row-menu',
    keys: ['Shift+F10', 'ContextMenu'],
    scope: 'target',
    group: 'Outline',
    label: 'Row actions menu',
  },
  {
    id: 'rename',
    keys: ['Enter', 'F2'],
    scope: 'target',
    group: 'Edit',
    label: 'Rename (Enter on a row just added starts the next row)',
    actions: ['rename'],
  },
  {
    id: 'complete-toggle',
    keys: ['Space', 'x'],
    scope: 'row',
    group: 'Edit',
    label: 'Complete / reopen',
    actions: ['complete', 'reopen'],
  },
  {
    id: 'backlog-toggle',
    keys: ['b'],
    scope: 'target',
    group: 'Edit',
    label: 'Send to backlog / restore from backlog',
    actions: ['backlog.send', 'backlog.restore'],
  },
  {
    id: 'date-set',
    keys: ['d'],
    scope: 'target',
    group: 'Edit',
    label: 'Set date…',
    actions: ['date.set'],
  },
  {
    id: 'date-clear',
    keys: ['Shift+d'],
    scope: 'target',
    group: 'Edit',
    label: 'Clear date',
    actions: ['date.clear'],
  },
  {
    id: 'assign',
    keys: ['p'],
    scope: 'target',
    group: 'Edit',
    label: 'Assign…',
    actions: ['assignee.set'],
  },
  {
    id: 'unassign',
    keys: ['Shift+p'],
    scope: 'target',
    group: 'Edit',
    label: 'Unassign',
    actions: ['assignee.clear'],
  },
  {
    id: 'note',
    keys: ['e'],
    scope: 'target',
    group: 'Edit',
    label: 'Edit note',
    actions: ['note.edit'],
  },
  {
    id: 'color',
    keys: ['c'],
    scope: 'target',
    group: 'Edit',
    label: 'Change colour (areas)',
    actions: ['color.set'],
  },
  {
    id: 'icon',
    keys: ['i'],
    scope: 'target',
    group: 'Edit',
    label: 'Change icon (areas) / set photo… (people)',
    actions: ['icon.set', 'avatar.set'],
  },
  {
    id: 'avatar-clear',
    keys: ['Shift+i'],
    scope: 'target',
    group: 'Edit',
    label: 'Remove photo (people)',
    actions: ['avatar.clear'],
  },
  {
    id: 'delete',
    keys: ['Delete', 'Backspace'],
    scope: 'target',
    group: 'Edit',
    label: 'Delete (undo brings it back)',
    actions: ['delete'],
  },
  {
    id: 'restore',
    keys: ['r'],
    scope: 'target',
    group: 'Edit',
    label: 'Restore from Trash',
    actions: ['restore'],
  },
];

/** The modifier-relevant fields of a `KeyboardEvent`. */
export interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Keys that only modify others, plus keys that name no key. */
const IGNORED_KEYS: Record<string, true> = {
  Shift: true,
  Control: true,
  Alt: true,
  Meta: true,
  AltGraph: true,
  CapsLock: true,
  OS: true,
  Dead: true,
  Unidentified: true,
};

/**
 * The canonical combo of a key event: modifiers in the order `Mod`, `Ctrl`, `Meta`, `Alt`, `Shift`,
 * then the key. `Mod` is Command on macOS and Control elsewhere. Letters are lowercase with
 * `Shift` as a modifier (Caps Lock alone does not count); other printable characters drop `Shift`,
 * which typing them already implies (`?`); the space bar is `Space`. Null for a bare modifier.
 */
export function comboOf(event: KeyInput, mac: boolean): string | null {
  const { key } = event;
  if (key === '' || Object.hasOwn(IGNORED_KEYS, key)) return null;
  const parts: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) parts.push('Mod');
  if (mac && event.ctrlKey) parts.push('Ctrl');
  if (!mac && event.metaKey) parts.push('Meta');
  if (event.altKey) parts.push('Alt');
  let name = key;
  if (key === ' ') name = 'Space';
  const printable = name.length === 1;
  const letter = printable && name.toLowerCase() !== name.toUpperCase();
  if (event.shiftKey && (!printable || letter)) parts.push('Shift');
  parts.push(letter ? name.toLowerCase() : name);
  return parts.join('+');
}

/** Where focus is when a key arrives, as the shell sees it. */
export interface ShortcutContext {
  /** A text field, textarea, select, or editable element has focus: shortcuts stay out. */
  editing: boolean;
  /** A dialog (palette, picker, menu) is open: it handles its own keys. */
  dialog: boolean;
  /** `row`: an outline row has focus; `header`: focus rests on the page; `none`: on a control. */
  target: 'row' | 'header' | 'none';
}

const BY_COMBO = new Map<string, Shortcut>();
for (const shortcut of SHORTCUTS) {
  for (const key of shortcut.keys) {
    if (BY_COMBO.has(key)) throw new Error(`shortcut combo ${key} is bound twice`);
    BY_COMBO.set(key, shortcut);
  }
}

/** The shortcut a key event triggers in `context`, or null when it should pass through. */
export function resolveShortcut(
  event: KeyInput,
  context: ShortcutContext,
  mac: boolean,
): Shortcut | null {
  if (context.editing || context.dialog) return null;
  const combo = comboOf(event, mac);
  if (combo === null) return null;
  const shortcut = BY_COMBO.get(combo);
  if (!shortcut) return null;
  switch (shortcut.scope) {
    case 'global':
      return shortcut;
    case 'target':
      return context.target === 'none' ? null : shortcut;
    case 'row':
      return context.target === 'row' ? shortcut : null;
  }
}

/** The shortcut that performs registry action `id`, if any. */
export function shortcutForAction(id: ActionId): Shortcut | undefined {
  return SHORTCUTS.find((s) => s.actions?.includes(id));
}

export function shortcutById(id: ShortcutId): Shortcut {
  const shortcut = SHORTCUTS.find((s) => s.id === id);
  if (!shortcut) throw new Error(`unknown shortcut ${id}`);
  return shortcut;
}

const KEY_LABELS: Record<string, [mac: string, other: string]> = {
  Mod: ['⌘', 'Ctrl'],
  Ctrl: ['⌃', 'Ctrl'],
  Meta: ['⌘', 'Meta'],
  Alt: ['⌥', 'Alt'],
  Shift: ['⇧', 'Shift'],
  ArrowUp: ['↑', '↑'],
  ArrowDown: ['↓', '↓'],
  ArrowLeft: ['←', '←'],
  ArrowRight: ['→', '→'],
  Enter: ['↩', 'Enter'],
  Backspace: ['⌫', 'Backspace'],
  Delete: ['⌦', 'Delete'],
  Escape: ['Esc', 'Esc'],
  ContextMenu: ['Menu', 'Menu'],
};

/**
 * The key caps of a combo for display: `Mod+k` → `['⌘', 'K']` on macOS, `['Ctrl', 'K']` elsewhere.
 * A bare letter stays lowercase (`d` → `['d']`): a capital would read as Shift+letter, which is
 * another shortcut (`Shift+d` → `['Shift', 'D']`).
 */
export function comboKeys(combo: string, mac: boolean): string[] {
  // A trailing '+' is the plus key itself.
  const parts = combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+');
  const chord = parts.length > 1;
  return parts.map((part) => {
    const label = KEY_LABELS[part];
    if (label) return mac ? label[0] : label[1];
    return part.length === 1 && chord ? part.toUpperCase() : part;
  });
}

/** A combo as one string for display, e.g. `⌘K` or `Ctrl+K`. */
export function formatCombo(combo: string, mac: boolean): string {
  return comboKeys(combo, mac).join(mac ? '' : '+');
}

/** True on Apple platforms, where `Mod` is Command. */
export function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}
