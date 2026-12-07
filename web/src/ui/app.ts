// App-wide state behind the shell: routing, the focused view, dialogs, the toast, and the one path
// every write takes — an action plan (or view/conflict commands) sent through the sync engine with
// its inverse pushed on the undo stack (contract §10, §11).
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  flush,
  type Accessor,
} from 'solid-js';
import {
  checkAction,
  createUndoStack,
  invertCommands,
  planAction,
  popUndo,
  pushUndo,
  type ActionId,
  type ArgsOf,
  type CommandPlan,
  type EntityActionId,
  type EntityRef,
  type NotApplicableReason,
  type PlanOf,
  type ReorderArgs,
  type TargetOf,
} from '../actions/index.ts';
import type { Area, Command, Item, Person, View } from '../contract.ts';
import type { Tables } from '../model/tree.ts';
import { applyCommand, type SyncEngine, type SyncStatus } from '../sync/index.ts';
import {
  areaFocusView,
  itemFocusView,
  localDay,
  personFocusView,
  type ViewDef,
} from '../views/index.ts';
import { creationDefaults, defaultKind, viewPlacement } from './create.ts';
import { focusRow, refocusAfter, rowNeighbours } from './dom.ts';
import { siblingCreate, type ActionEntry } from './entries.ts';
import { dayLabel, itemRef, itemTitle, refName, rowName } from './format.ts';
import {
  DEFAULT_PROGRESS,
  endTour,
  GUIDE_STORAGE_KEY,
  isFreshDatabase,
  markExplored,
  markTipped,
  parseProgress,
  recordEvent,
  serializeProgress,
  startTour,
  stepTour,
  tipFor,
  type FeatureId,
  type GuideEvent,
  type GuideProgress,
} from './guide.ts';
import { DEFAULT_ROUTE, entityRoute, formatRoute, parseRoute, type Route } from './router.ts';
import type { ShortcutId } from './shortcuts.ts';
import type { ViewForm } from './viewform.ts';

/** The one modal surface open at a time (pickers, palette, menus, the mobile drawer). */
export type DialogState =
  | { type: 'palette'; target: EntityRef | null }
  | { type: 'help' }
  | { type: 'quick-add' }
  | { type: 'sync' }
  | { type: 'drawer' }
  | { type: 'new-area' }
  | { type: 'new-person' }
  | { type: 'date'; ref: EntityRef }
  | { type: 'person'; ref: EntityRef }
  | { type: 'color'; ref: EntityRef }
  | { type: 'move'; ref: EntityRef; area: boolean; under: boolean }
  | { type: 'note'; ref: EntityRef }
  | { type: 'menu'; ref: EntityRef; anchor: DOMRect | null }
  | { type: 'view-editor'; viewId: string | null; form: ViewForm }
  | { type: 'guide' };

/** What the main pane shows for the current route. */
export type Focus =
  | { kind: 'view'; view: View; def: ViewDef }
  | { kind: 'area'; area: Area; def: ViewDef; ref: EntityRef }
  | { kind: 'item'; item: Item; def: ViewDef; ref: EntityRef }
  | { kind: 'person'; person: Person; def: ViewDef; ref: EntityRef }
  | { kind: 'conflicts' }
  | { kind: 'missing'; route: Route };

export interface Toast {
  id: number;
  message: string;
  /** Offers the Undo button (the toast's action is the top of the undo stack). */
  undoable: boolean;
  /** A one-time shortcut tip for an action just performed with the pointer. */
  tip?: ShortcutId;
}

const REASONS: Record<NotApplicableReason, string> = {
  missing: 'it no longer exists',
  wrong_type: 'it does not apply here',
  not_root: 'only top-level tasks can do that',
  in_trash: 'it is in Trash',
  not_deleted: 'it is not in Trash',
  status: 'its status does not allow it',
  unset: 'nothing is set',
  no_siblings: 'there is nothing to reorder it with',
  no_previous_sibling: 'there is no row above it to indent under',
  no_parent: 'it is already at the top level',
  no_target: 'there is nowhere to choose from',
  not_sibling: 'that row is not beside it',
  no_change: 'nothing would change',
  cycle: 'an item cannot go under itself',
  target_missing: 'the destination no longer exists',
  target_in_trash: 'the destination is in Trash',
  invalid_placement: 'that placement is not allowed',
  invalid_value: 'that value is not valid',
};

const LABELS: Record<ActionId, string> = {
  'area.create': 'add the area',
  'project.create': 'add the project',
  'task.create': 'add the task',
  'person.create': 'add the person',
  rename: 'rename',
  delete: 'delete',
  restore: 'restore',
  'note.edit': 'edit the note',
  open: 'open',
  reorder: 'move',
  'color.set': 'change the colour',
  'date.set': 'set the date',
  'date.clear': 'clear the date',
  'assignee.set': 'assign',
  'assignee.clear': 'unassign',
  complete: 'complete',
  reopen: 'reopen',
  'backlog.send': 'send to backlog',
  'backlog.restore': 'restore from backlog',
  'area.move': 'move',
  indent: 'indent',
  outdent: 'outdent',
  'move.under': 'move',
  'child.add': 'add a subtask',
  'convert.to_project': 'convert to a project',
  'convert.to_task': 'convert to a task',
};

/** The toast for a performed action, worded from the state before it. */
function actionMessage(tables: Tables, id: ActionId, target: unknown, args: unknown): string {
  const a = args as Record<string, unknown>;
  const name = (): string => `“${refName(tables, target as EntityRef) ?? 'Untitled'}”`;
  const quoted = (text: unknown): string =>
    `“${typeof text === 'string' && text.trim() !== '' ? text : 'Untitled'}”`;
  switch (id) {
    case 'area.create':
      return `Added area ${quoted(a.name)}`;
    case 'project.create':
      return `Added project ${quoted(a.title)}`;
    case 'task.create':
      return `Added ${quoted(a.title)}`;
    case 'person.create':
      return `Added ${quoted(a.name)}`;
    case 'rename':
      return `Renamed to ${quoted(a.text)}`;
    case 'delete':
      return `Deleted ${name()}`;
    case 'restore':
      return `Restored ${name()}`;
    case 'note.edit':
      return `Saved the note on ${name()}`;
    case 'open':
      return `Opened ${name()}`;
    case 'reorder':
      return `Moved ${name()}`;
    case 'color.set':
      return `Changed the colour of ${name()}`;
    case 'date.set':
      return `Set ${name()} to ${typeof a.date === 'string' ? dayLabel(a.date, localDay(new Date())) : 'a date'}`;
    case 'date.clear':
      return `Cleared the date of ${name()}`;
    case 'assignee.set': {
      const person = tables.people[a.assignee_id as string];
      return `Assigned ${name()} to ${person ? rowName(person) : 'someone'}`;
    }
    case 'assignee.clear':
      return `Unassigned ${name()}`;
    case 'complete':
      return `Completed ${name()}`;
    case 'reopen':
      return `Reopened ${name()}`;
    case 'backlog.send':
      return `Sent ${name()} to backlog`;
    case 'backlog.restore':
      return `Restored ${name()} from backlog`;
    case 'area.move': {
      const area = a.area_id === null ? null : tables.areas[a.area_id as string];
      return `Moved ${name()} to ${area ? rowName(area) : 'Inbox'}`;
    }
    case 'indent':
      return `Indented ${name()}`;
    case 'outdent':
      return `Outdented ${name()}`;
    case 'move.under': {
      const parent = tables.items[a.parent_id as string];
      return `Moved ${name()} under ${quoted(parent ? itemTitle(parent) : undefined)}`;
    }
    case 'child.add':
      return `Added a subtask to ${name()}`;
    case 'convert.to_project':
      return `Converted ${name()} to a project`;
    case 'convert.to_task':
      return `Converted ${name()} to a task`;
  }
}

/** The ref an outline row element (`data-row-id`, `data-row-type`) stands for. */
export function rowElementRef(row: HTMLElement): EntityRef | null {
  const id = row.dataset.rowId;
  const type = row.dataset.rowType;
  if (!id || (type !== 'area' && type !== 'project' && type !== 'task' && type !== 'person')) {
    return null;
  }
  return { type, id };
}

/** The ref of a row in the entity tables, for actions. */
export function refOfRow(
  table: 'areas' | 'items' | 'people',
  row: Area | Item | Person,
): EntityRef {
  if (table === 'items') return itemRef(row as Item);
  return { type: table === 'areas' ? 'area' : 'person', id: row.id };
}

/** The onboarding guide: the welcome, the tour, Show me spotlights, and shortcut tips. */
export interface Guide {
  progress: Accessor<GuideProgress>;
  /** The welcome card is offered (fresh database, not yet answered). */
  welcome: Accessor<boolean>;
  /** The feature a Show me spotlight shows, or null. */
  spotlight: Accessor<FeatureId | null>;
  /** Tips apply: wide layout and a fine pointer. */
  keyboardLayout(): boolean;
  /** Closes any dialog, ends a spotlight, goes to the default route, and shows tour step 1. */
  startTour(): void;
  stepTour(delta: 1 | -1): void;
  endTour(): void;
  /** "Not now": the welcome is answered, no tour. */
  dismissWelcome(): void;
  /** Closes any dialog, marks `id` explored, and spotlights it. */
  show(id: FeatureId): void;
  closeSpotlight(): void;
  setTips(on: boolean): void;
  /** Last input was a pointer (set by the shell's capture listeners). */
  setPointerInput(pointer: boolean): void;
  record(event: GuideEvent): void;
}

export interface AppOptions {
  engine: SyncEngine;
  /** Apple keyboard conventions (`Mod` = Command). */
  mac: boolean;
}

/** The app state every component reads through {@link AppContext}. */
export interface App {
  engine: SyncEngine;
  /** Visible state (server rows plus pending commands), reactive per row and column. */
  tables: Tables;
  status: SyncStatus;
  mac: boolean;
  /** The viewer's local day, `YYYY-MM-DD`. */
  today: Accessor<string>;
  setToday(day: string): void;
  /** Below the 768px breakpoint: drawer navigation and the bottom thumb bar. */
  narrow: Accessor<boolean>;
  setNarrow(narrow: boolean): void;
  route: Accessor<Route>;
  /** Goes to `route`; `focusTitle` moves focus to the new pane's title once it shows. */
  navigate(route: Route, focusTitle?: boolean): void;
  /** Reads `location.hash` after a change, canonicalizing unknown hashes. */
  syncHash(): void;
  focus: Accessor<Focus>;
  focusDef(): ViewDef | null;
  headerRef(): EntityRef | null;
  dialog: Accessor<DialogState | null>;
  openDialog(next: DialogState): void;
  /** Opens the palette on the focused row, else on the focused view's own entity. */
  openPalette(): void;
  closeDialog(): void;
  toast: Accessor<Toast | null>;
  notify(message: string, undoable?: boolean): void;
  dismissToast(): void;
  canUndo(): boolean;
  undoLabel(): string | null;
  undo(): void;
  perform<A extends ActionId>(id: A, target: TargetOf<A>, args: ArgsOf<A>): PlanOf<A> | null;
  invoke(id: EntityActionId, ref: EntityRef, reorder?: ReorderArgs): void;
  /** From a picker: closes the dialog, then performs the action, keeping focus near the row. */
  finish<A extends EntityActionId>(id: A, ref: EntityRef, args: ArgsOf<A>): void;
  moveTo(ref: EntityRef): void;
  commitCommands(label: string, commands: Command[]): void;
  assignNewPerson(ref: EntityRef, name: string): void;
  performOnRow(run: () => unknown, rowId: string | null): void;
  /** Creates an empty row after `item` and starts editing it (outliner Enter). */
  addSibling(item: Item): void;
  /** Runs a row menu or palette entry on `ref`. */
  runEntry(entry: ActionEntry, ref: EntityRef): void;
  addToView(title: string, kind?: Item['kind']): string | null;
  addToInbox(title: string): string | null;
  /** The latest request to focus the view's inline add (`n`, `Shift+N`). */
  addRequest: Accessor<{ kind: Item['kind']; seq: number } | null>;
  /** Focuses the inline add of the focused view, or quick add where the view takes no rows. */
  requestAdd(kind: Item['kind']): void;
  guide: Guide;
}

/** Builds the app state. Call inside a reactive owner (the root component). */
export function createApp(options: AppOptions): App {
  const { engine, mac } = options;
  const tables: Tables = engine.tables;
  const status: SyncStatus = engine.status;

  // ── Time and layout ────────────────────────────────────────────────────────────────────────
  const [today, setToday] = createSignal(localDay(new Date()));
  const [narrow, setNarrow] = createSignal(false);

  // ── Routing ─────────────────────────────────────────────────────────────────────────────────
  const [hash, setHash] = createSignal(location.hash);
  const route = createMemo<Route>(() => parseRoute(hash()) ?? DEFAULT_ROUTE);

  let focusTitleOnRoute = false;

  function navigate(next: Route, focusTitle = false): void {
    const target = formatRoute(next);
    if (location.hash === target) {
      if (focusTitle) focusPaneTitle();
      return;
    }
    focusTitleOnRoute = focusTitle;
    location.hash = target;
  }

  function focusPaneTitle(): void {
    flush();
    document.getElementById('pane-title')?.focus();
  }

  /** Reads the hash after a change; canonicalizes unknown hashes to the default route. */
  function syncHash(): void {
    if (parseRoute(location.hash) === null) {
      history.replaceState(history.state, '', formatRoute(DEFAULT_ROUTE));
    }
    setHash(location.hash);
    record({ type: 'route', route: parseRoute(location.hash) ?? DEFAULT_ROUTE });
    if (focusTitleOnRoute) {
      focusTitleOnRoute = false;
      focusPaneTitle();
    }
  }

  const focus = createMemo<Focus>(() => {
    const r = route();
    switch (r.type) {
      case 'conflicts':
        return { kind: 'conflicts' };
      case 'view': {
        const view = tables.views[r.id];
        return view && view.deleted_at === null
          ? { kind: 'view', view, def: view }
          : { kind: 'missing', route: r };
      }
      case 'area': {
        const area = tables.areas[r.id];
        return area
          ? { kind: 'area', area, def: areaFocusView(r.id), ref: { type: 'area', id: r.id } }
          : { kind: 'missing', route: r };
      }
      case 'item': {
        const item = tables.items[r.id];
        return item
          ? { kind: 'item', item, def: itemFocusView(r.id), ref: itemRef(item) }
          : { kind: 'missing', route: r };
      }
      case 'person': {
        const person = tables.people[r.id];
        return person
          ? {
              kind: 'person',
              person,
              def: personFocusView(r.id),
              ref: { type: 'person', id: r.id },
            }
          : { kind: 'missing', route: r };
      }
    }
  });

  /** The focused view's own entity, the target of shortcuts when no row has focus. */
  function headerRef(): EntityRef | null {
    const f = focus();
    return f.kind === 'area' || f.kind === 'item' || f.kind === 'person' ? f.ref : null;
  }

  /** The view definition rows are added to and evaluated with, if the pane shows one. */
  function focusDef(): ViewDef | null {
    const f = focus();
    return f.kind === 'conflicts' || f.kind === 'missing' ? null : f.def;
  }

  // ── Dialogs ─────────────────────────────────────────────────────────────────────────────────
  const [dialog, setDialog] = createSignal<DialogState | null>(null);
  let returnFocus: HTMLElement | null = null;
  /** The row or header an open palette, menu, or picker acts on, for refocusing afterwards. */
  let returnRow: string | null = null;

  function openDialog(next: DialogState): void {
    if (dialog() === null) {
      const active = document.activeElement;
      returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
      const row = returnFocus?.closest<HTMLElement>('[role="treeitem"]');
      returnRow = row?.dataset.rowId ?? null;
    }
    setDialog(next);
    record({ type: 'dialog', dialog: next.type });
  }

  function openPalette(): void {
    const row = document.activeElement?.closest<HTMLElement>('[role="treeitem"]');
    openDialog({ type: 'palette', target: row ? rowElementRef(row) : headerRef() });
  }

  /** Closes the open dialog and puts focus back where it was (or near it, if that row left). */
  function closeDialog(): void {
    if (dialog() === null) return;
    setDialog(null);
    flush();
    const back = returnFocus;
    const row = returnRow;
    returnFocus = null;
    returnRow = null;
    if (back?.isConnected) back.focus();
    else if (row) refocusAfter([row]);
  }

  // ── Guide ───────────────────────────────────────────────────────────────────────────────────
  /** Progress as last written; the signal mirrors it for rendering. */
  let progressNow = loadProgress();
  const [progress, setProgress] = createSignal<GuideProgress>(progressNow);
  const [fresh, setFresh] = createSignal(false);
  const [spotlight, setSpotlight] = createSignal<FeatureId | null>(null);
  let pointerInput = false;

  function loadProgress(): GuideProgress {
    try {
      return parseProgress(localStorage.getItem(GUIDE_STORAGE_KEY));
    } catch {
      return DEFAULT_PROGRESS;
    }
  }

  /** Shows and persists `next` (a no-op when the pure update returned the same object). */
  function updateProgress(next: GuideProgress): void {
    if (next === progressNow) return;
    progressNow = next;
    setProgress(next);
    try {
      localStorage.setItem(GUIDE_STORAGE_KEY, serializeProgress(next));
    } catch {
      // Storage can be unavailable (private modes); progress then lasts until reload.
    }
  }

  function record(event: GuideEvent): void {
    updateProgress(recordEvent(progressNow, event));
  }

  // Once the engine has a base, offer the welcome on a fresh database; an existing one answers it.
  createEffect(
    () => status.cursor !== null && !progress().welcomed,
    (unanswered) => {
      if (!unanswered) return;
      if (isFreshDatabase(engine.current())) setFresh(true);
      else updateProgress({ ...progressNow, welcomed: true });
    },
  );

  const keyboardLayout = (): boolean => !narrow() && window.matchMedia('(pointer: fine)').matches;

  const guide: Guide = {
    progress,
    welcome: () => fresh() && !progress().welcomed,
    spotlight,
    keyboardLayout,
    startTour: () => {
      closeDialog();
      setSpotlight(null);
      navigate(DEFAULT_ROUTE);
      updateProgress(startTour(progressNow));
    },
    stepTour: (delta) => updateProgress(stepTour(progressNow, delta)),
    endTour: () => updateProgress(endTour(progressNow)),
    dismissWelcome: () => updateProgress(endTour(progressNow)),
    show: (id) => {
      closeDialog();
      updateProgress(markExplored(progressNow, id));
      setSpotlight(id);
    },
    closeSpotlight: () => setSpotlight(null),
    setTips: (on) => {
      if (progressNow.tips !== on) updateProgress({ ...progressNow, tips: on });
    },
    setPointerInput: (pointer) => {
      pointerInput = pointer;
    },
    record,
  };

  // ── Toast and undo ──────────────────────────────────────────────────────────────────────────
  const [toast, setToast] = createSignal<Toast | null>(null);
  let toastSeq = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function notify(message: string, undoable = false, tip?: ShortcutId): void {
    clearTimeout(toastTimer);
    const id = ++toastSeq;
    setToast({ id, message, undoable, tip });
    toastTimer = setTimeout(() => {
      if (toast()?.id === id) setToast(null);
    }, 8000);
  }

  function dismissToast(): void {
    clearTimeout(toastTimer);
    setToast(null);
  }

  const [undoStack, setUndoStack] = createSignal(createUndoStack());

  function send(commands: readonly Command[]): void {
    for (const command of commands) {
      engine.enqueue(command).catch((error: unknown) => {
        notify(`Could not save on this device: ${error instanceof Error ? error.message : error}`);
      });
    }
  }

  /** Sends `commands` and records `undo` under `label` (also the toast, with an optional tip). */
  function commit(
    label: string,
    commands: readonly Command[],
    undo: readonly Command[],
    tip?: ShortcutId,
  ): void {
    if (commands.length === 0) return;
    send(commands);
    setUndoStack((stack) => pushUndo(stack, { label, commands: undo }));
    notify(label, true, tip);
  }

  /** Sends client-side writes that are not registry actions (views, conflicts), with their undo. */
  function commitCommands(label: string, commands: Command[]): void {
    commit(label, commands, invertCommands(engine.current(), commands));
  }

  function undo(): void {
    const { entry, stack } = popUndo(undoStack());
    if (!entry) {
      notify('Nothing to undo');
      return;
    }
    setUndoStack(stack);
    send(entry.commands);
    notify(`Undid: ${entry.label}`);
    record({ type: 'undo' });
  }

  // ── Actions ─────────────────────────────────────────────────────────────────────────────────
  const newId = (): string => crypto.randomUUID();

  /**
   * Plans and performs registry action `id`. Returns the plan, or null when the action did not
   * apply (the toast says why; an edit that changes nothing stays silent). `open` navigates.
   */
  function perform<A extends ActionId>(
    id: A,
    target: TargetOf<A>,
    args: ArgsOf<A>,
  ): PlanOf<A> | null {
    const before = engine.current();
    const plan = planAction({ tables: before, newId }, id, target, args);
    if (!plan.ok) {
      if (plan.reason !== 'no_change') notify(`Can't ${LABELS[id]}: ${REASONS[plan.reason]}`);
      return null;
    }
    if (plan.kind === 'navigate') {
      navigate(entityRoute(plan.target));
      record({ type: 'action', id });
      return plan;
    }
    // A pointer-performed action with a keyboard shortcut teaches the shortcut, once.
    const tip =
      pointerInput && plan.commands.length > 0 ? tipFor(progressNow, id, keyboardLayout()) : null;
    commit(actionMessage(before, id, target, args), plan.commands, plan.undo, tip ?? undefined);
    if (tip) updateProgress(markTipped(progressNow, tip));
    record({ type: 'action', id });
    return plan;
  }

  /** Performs two plans as one undoable step (create a person, then assign them). */
  function performChain(label: string, plans: readonly CommandPlan[]): void {
    commit(
      label,
      plans.flatMap((p) => p.commands),
      [...plans].reverse().flatMap((p) => p.undo),
    );
  }

  /** Tables after `commands`, as the optimistic apply would show them. */
  function after(tables: Tables, commands: readonly Command[]): Tables {
    const now = new Date().toISOString();
    return commands.reduce((t, c) => applyCommand(t, c, now), tables);
  }

  /** `assignee.set` to a new person called `name`, as one undoable step. */
  function assignNewPerson(ref: EntityRef, name: string): void {
    const before = engine.current();
    const created = planAction({ tables: before, newId }, 'person.create', null, { name });
    if (!created.ok) return;
    const personId = created.commands[0]!.id;
    const assigned = planAction(
      { tables: after(before, created.commands), newId },
      'assignee.set',
      ref,
      { assignee_id: personId },
    );
    if (!assigned.ok) {
      notify(`Can't assign: ${REASONS[assigned.reason]}`);
      return;
    }
    performChain(`Assigned “${refName(before, ref) ?? 'Untitled'}” to new person “${name}”`, [
      created,
      assigned,
    ]);
    record({ type: 'action', id: 'assignee.set' });
  }

  /** Runs an action on a row and keeps keyboard focus on it or, if it left the view, nearby. */
  function performOnRow(run: () => unknown, rowId: string | null): void {
    const neighbours = rowId ? [rowId, ...rowNeighbours(rowId)] : [];
    run();
    if (rowId) refocusAfter(neighbours);
  }

  /** Creates an empty item after row `item` (outliner Enter) and starts editing it. */
  function addSibling(item: Item): void {
    const def = focusDef();
    const { action, target } = siblingCreate(item);
    const args = { title: '', ...(def ? creationDefaults(def, today()) : {}) };
    const plan = perform(action, target, args);
    if (plan) focusRow(plan.commands[0]!.id, true);
  }

  function runEntry(entry: ActionEntry, ref: EntityRef): void {
    if (entry.action === 'task.create' || entry.action === 'project.create') {
      const item = engine.current().items[ref.id];
      if (item) addSibling(item);
      return;
    }
    invoke(entry.action, ref, entry.reorder);
  }

  /** Adds an item with `title` where the focused view adds rows (its inline add). */
  function addToView(title: string, kind?: Item['kind']): string | null {
    const def = focusDef();
    const placement = def ? viewPlacement(def) : { parent_id: null, area_id: null };
    if (!def || !placement) return addToInbox(title);
    const chosen = kind ?? defaultKind(def, placement);
    const args = { title, ...creationDefaults(def, today()) };
    const plan =
      chosen === 'project' && placement.parent_id === null
        ? perform('project.create', placement, args)
        : perform('task.create', placement, args);
    return plan ? plan.commands[0]!.id : null;
  }

  /** Quick add (contract §10): a task in Inbox. */
  function addToInbox(title: string): string | null {
    const plan = perform('task.create', { parent_id: null, area_id: null }, { title });
    return plan ? plan.commands[0]!.id : null;
  }

  /**
   * Starts registry action `id` on `ref` from any entry point (palette, shortcut, row menu):
   * actions that need input open their picker or editor, the rest run at once.
   */
  function invoke(id: EntityActionId, ref: EntityRef, reorder?: ReorderArgs): void {
    const tablesNow = engine.current();
    const check = checkAction(tablesNow, id, ref);
    // With nobody to pick, the person picker still offers to create someone.
    const creatable = id === 'assignee.set' && !check.ok && check.reason === 'no_target';
    if (!check.ok && !creatable) {
      notify(`Can't ${LABELS[id]}: ${REASONS[check.reason]}`);
      return;
    }
    const rowId = ref.type === 'project' || ref.type === 'task' ? ref.id : null;
    switch (id) {
      case 'rename':
        focusRow(ref.id, true);
        return;
      case 'note.edit':
        openDialog({ type: 'note', ref });
        return;
      case 'color.set':
        openDialog({ type: 'color', ref });
        return;
      case 'date.set':
        openDialog({ type: 'date', ref });
        return;
      case 'assignee.set':
        openDialog({ type: 'person', ref });
        return;
      case 'area.move':
      case 'move.under':
        openDialog({ type: 'move', ref, area: id === 'area.move', under: id === 'move.under' });
        return;
      case 'open':
        navigate(entityRoute(ref));
        return;
      case 'child.add': {
        const plan = perform('child.add', ref, { title: '' });
        if (plan) focusRow(plan.commands[0]!.id, true);
        return;
      }
      case 'reorder':
        performOnRow(() => perform('reorder', ref, reorder ?? { to: 'up' }), rowId);
        return;
      default:
        performOnRow(() => perform(id, ref, {}), rowId);
    }
  }

  const [addRequest, setAddRequest] = createSignal<{ kind: Item['kind']; seq: number } | null>(
    null,
  );
  let addSeq = 0;

  function requestAdd(kind: Item['kind']): void {
    const def = focusDef();
    if (def && viewPlacement(def)) setAddRequest({ kind, seq: ++addSeq });
    else openDialog({ type: 'quick-add' });
  }

  function finish<A extends EntityActionId>(id: A, ref: EntityRef, args: ArgsOf<A>): void {
    closeDialog();
    const rowId = ref.type === 'project' || ref.type === 'task' ? ref.id : null;
    performOnRow(() => perform(id, ref, args), rowId);
  }

  /** "Move to…": the combined picker of `area.move` and `move.under` targets. */
  function moveTo(ref: EntityRef): void {
    const t = engine.current();
    const area = checkAction(t, 'area.move', ref);
    const under = checkAction(t, 'move.under', ref);
    if (!area.ok && !under.ok) {
      const reason = area.reason === 'wrong_type' ? under.reason : area.reason;
      notify(`Can't move: ${REASONS[reason]}`);
      return;
    }
    openDialog({ type: 'move', ref, area: area.ok, under: under.ok });
  }

  return {
    engine,
    tables,
    status,
    mac,
    today,
    setToday,
    narrow,
    setNarrow,
    route,
    navigate,
    syncHash,
    focus,
    focusDef,
    headerRef,
    dialog,
    openDialog,
    openPalette,
    closeDialog,
    toast,
    notify,
    dismissToast,
    canUndo: (): boolean => undoStack().entries.length > 0,
    undoLabel: (): string | null => undoStack().entries.at(-1)?.label ?? null,
    undo,
    perform,
    invoke,
    finish,
    moveTo,
    commitCommands,
    assignNewPerson,
    performOnRow,
    addSibling,
    runEntry,
    addToView,
    addToInbox,
    addRequest,
    requestAdd,
    guide,
  };
}

/** The app state, provided by the root component. */
export const AppContext = createContext<App>();
