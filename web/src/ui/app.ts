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
  type ItemCreateTarget,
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
  sameViewDef,
  type ViewDef,
} from '../views/index.ts';
import { creationDefaults, quickAddCreate, viewPlacement } from './create.ts';
import { focusRow, refocusAfter, rowNeighbours } from './dom.ts';
import { siblingCreate, type ActionEntry } from './entries.ts';
import { areaLabel, dayLabel, itemRef, itemTitle, refName, rowName } from './format.ts';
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
import { parseQuickAdd } from './quickadd.ts';
import {
  DEFAULT_ROUTE,
  entityRoute,
  formatRoute,
  parseRoute,
  type BaseRoute,
  type Route,
} from './router.ts';
import type { ShortcutId } from './shortcuts.ts';
import { patchViewCommand, type ViewForm } from './viewform.ts';

/** The one modal surface open at a time (pickers, palette, menus, the mobile drawer). */
export type DialogState =
  | { type: 'palette'; target: EntityRef | null }
  | { type: 'help' }
  | { type: 'quick-add' }
  | { type: 'sync' }
  | { type: 'drawer' }
  /** `parentId`: the top-level area the new area starts inside (a sub-area), else top level. */
  | { type: 'new-area'; parentId?: string }
  | { type: 'new-person' }
  | { type: 'date'; ref: EntityRef }
  | { type: 'person'; ref: EntityRef }
  | { type: 'color'; ref: EntityRef }
  | { type: 'icon'; ref: EntityRef }
  | { type: 'avatar'; ref: EntityRef }
  | { type: 'move'; ref: EntityRef; area: boolean; under: boolean }
  | { type: 'nest'; ref: EntityRef }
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
  /** A query route: the draft `def` shows even when the row of its `base` is gone. */
  | { kind: 'query'; def: ViewDef; base: BaseRoute | null }
  | { kind: 'conflicts' }
  | { kind: 'missing'; route: BaseRoute };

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
  too_deep: 'areas nest two levels deep at most',
};

const LABELS: Record<ActionId, string> = {
  'area.create': 'add the area',
  'task.create': 'add the task',
  'person.create': 'add the person',
  rename: 'rename',
  delete: 'delete',
  restore: 'restore',
  'note.edit': 'edit the note',
  open: 'open',
  reorder: 'move',
  'color.set': 'change the colour',
  'icon.set': 'change the icon',
  'avatar.set': 'set the photo',
  'avatar.clear': 'remove the photo',
  'date.set': 'set the date',
  'date.clear': 'clear the date',
  'assignee.set': 'assign',
  'assignee.clear': 'unassign',
  complete: 'complete',
  reopen: 'reopen',
  'backlog.send': 'send to backlog',
  'backlog.restore': 'restore from backlog',
  'area.move': 'move',
  'area.nest': 'nest the area',
  indent: 'indent',
  outdent: 'outdent',
  'move.under': 'move',
  'child.add': 'add a subtask',
};

/**
 * Where a new root row went, for its toast (" to Home", " to Inbox"): quick add and typed `+area`
 * codes can put it outside the focused view. A row added beside another (outliner Enter) or under
 * an item shows up where it was asked for, so it gets no suffix.
 */
function destination(tables: Tables, target: unknown): string {
  const t = target as ItemCreateTarget;
  if (t.parent_id !== null || t.after !== undefined) return '';
  if (t.area_id === null) return ' to Inbox';
  const area = tables.areas[t.area_id];
  return ` to ${area ? rowName(area) : 'an area'}`;
}

/** The toast for a performed action, worded from the state before it. */
function actionMessage(tables: Tables, id: ActionId, target: unknown, args: unknown): string {
  const a = args as Record<string, unknown>;
  const name = (): string => `“${refName(tables, target as EntityRef) ?? 'Untitled'}”`;
  const quoted = (text: unknown): string =>
    `“${typeof text === 'string' && text.trim() !== '' ? text : 'Untitled'}”`;
  switch (id) {
    case 'area.create':
      return `Added area ${quoted(a.name)}`;
    case 'task.create':
      return `Added ${quoted(a.title)}${destination(tables, target)}`;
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
    case 'icon.set':
      return a.icon === null ? `Cleared the icon of ${name()}` : `Changed the icon of ${name()}`;
    case 'avatar.set':
      return `Set the photo of ${name()}`;
    case 'avatar.clear':
      return `Removed the photo of ${name()}`;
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
      return `Moved ${name()} to ${area ? areaLabel(tables, area) : 'Inbox'}`;
    }
    case 'area.nest': {
      const parent = a.parent_id === null ? null : tables.areas[a.parent_id as string];
      return parent
        ? `Nested ${name()} in ${areaLabel(tables, parent)}`
        : `Moved ${name()} to the top level`;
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
  }
}

/** The ref an outline row element (`data-row-id`, `data-row-type`) stands for. */
export function rowElementRef(row: HTMLElement): EntityRef | null {
  const id = row.dataset.rowId;
  const type = row.dataset.rowType;
  if (!id || (type !== 'area' && type !== 'task' && type !== 'person')) {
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

/**
 * The name of the view a base route shows: the saved view's, or the area's, item's, or person's.
 * Null when that row is not on the device (or the saved view was deleted).
 */
export function baseName(tables: Tables, base: BaseRoute): string | null {
  switch (base.type) {
    case 'view': {
      const view = tables.views[base.id];
      if (!view || view.deleted_at !== null) return null;
      return view.name.trim() === '' ? 'Untitled view' : view.name;
    }
    case 'area': {
      const area = tables.areas[base.id];
      return area ? areaLabel(tables, area) : null;
    }
    case 'item': {
      const item = tables.items[base.id];
      return item ? itemTitle(item) : null;
    }
    case 'person': {
      const person = tables.people[base.id];
      return person ? rowName(person) : null;
    }
  }
}

/** The title of a query route's pane: the name of the view it edits, else "Query". */
export function queryTitle(tables: Tables, base: BaseRoute | null): string {
  return (base && baseName(tables, base)) ?? 'Query';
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
  /**
   * Shows `def` from the query bar: the view the focused query edits (a draft's base, else the
   * focused route) when `def` is that view's own definition, else a draft of it (a query route; no
   * base on Conflicts). Focus stays on the query bar.
   */
  applyDef(def: ViewDef): void;
  /** Saves the focused draft into the saved view it edits (undoable), then shows that view. */
  saveDraft(): void;
  /** Leaves the focused draft for the view it edits. */
  resetDraft(): void;
  /** Focuses and selects the focused view's query field, where the pane shows one. */
  focusQuery(): void;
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
  /**
   * The row being titled right after it was added (`Shift+Enter`, `a`, or a chained Enter): Enter
   * there starts the next row; on any other row Enter only saves. Null when no row is being added.
   */
  addingRow(): string | null;
  /**
   * Moves the adding mark back to `id` when that row was added in the current run (Backspace on an
   * emptied new row); for any other row, or null, ends the run, so Enter there only saves.
   */
  setAddingRow(id: string | null): void;
  /** Runs a row menu or palette entry on `ref`. */
  runEntry(entry: ActionEntry, ref: EntityRef): void;
  /**
   * Adds a row from typed `text` (a title plus `+area @person !date` codes) where the focused view
   * adds rows; returns its id, or null when it created nothing (bad codes: the toast says why).
   */
  addToView(text: string): string | null;
  /** Quick add: like {@link App.addToView}, but into Inbox unless a `+area` code says otherwise. */
  addToInbox(text: string): string | null;
  /** The latest request to focus the view's inline add (`n`). */
  addRequest: Accessor<{ seq: number } | null>;
  /** Focuses the inline add of the focused view, or quick add where the view takes no rows. */
  requestAdd(): void;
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
  /** The id of the query bar control to refocus once the next route shows (it may re-render). */
  let refocusOnRoute: string | null = null;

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
    } else if (refocusOnRoute !== null) {
      const id = refocusOnRoute;
      refocusOnRoute = null;
      flush();
      const control = document.getElementById(id) ?? document.getElementById('view-query');
      if (control && control !== document.activeElement) {
        control.focus();
        if (control instanceof HTMLInputElement) {
          control.setSelectionRange(control.value.length, control.value.length);
        }
      }
    }
  }

  /**
   * Goes to `next` from the query bar. Its field or select keeps focus once the pane re-renders
   * (it may be a new element); from its buttons, focus moves to the new pane's title.
   */
  function navigateFromQueryBar(next: Route): void {
    if (location.hash === formatRoute(next)) return;
    const active = document.activeElement;
    const control = active instanceof HTMLElement && active.closest('.query-bar') ? active : null;
    navigate(next, control !== null && control.id === '');
    refocusOnRoute = control && control.id !== '' ? control.id : null;
  }

  const focus = createMemo<Focus>(() => {
    const r = route();
    switch (r.type) {
      case 'query':
        return { kind: 'query', def: r.def, base: r.base };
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
          ? { kind: 'item', item, def: itemFocusView(r.id, tables), ref: itemRef(item) }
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

  /** The view the focused route's query edits: a draft's base, else the route itself. */
  function queryBase(): BaseRoute | null {
    const r = route();
    if (r.type === 'query') return r.base;
    return r.type === 'conflicts' ? null : r;
  }

  /** The definition base route `base` shows; null when its saved view is gone. */
  function baseDef(base: BaseRoute): ViewDef | null {
    switch (base.type) {
      case 'view': {
        const view = engine.current().views[base.id];
        return view && view.deleted_at === null ? view : null;
      }
      case 'area':
        return areaFocusView(base.id);
      case 'item':
        return itemFocusView(base.id, engine.current());
      case 'person':
        return personFocusView(base.id);
    }
  }

  function applyDef(def: ViewDef): void {
    const base = queryBase();
    const own = base ? baseDef(base) : null;
    navigateFromQueryBar(
      base && own && sameViewDef(def, own) ? base : { type: 'query', def, base },
    );
  }

  function saveDraft(): void {
    const r = route();
    if (r.type !== 'query') return;
    const base = r.base;
    if (base?.type !== 'view') return;
    const view = engine.current().views[base.id];
    if (!view || view.deleted_at !== null) {
      notify("Can't save: the view no longer exists");
      return;
    }
    const name = view.name.trim() === '' ? 'Untitled view' : view.name;
    const command = patchViewCommand(view, view.name, r.def);
    if (command) commitCommands(`Updated view “${name}”`, [command]);
    navigateFromQueryBar(base);
  }

  function resetDraft(): void {
    const r = route();
    if (r.type === 'query' && r.base) navigateFromQueryBar(r.base);
  }

  function focusQuery(): void {
    const field = document.getElementById('view-query');
    if (!(field instanceof HTMLInputElement)) return;
    field.focus();
    field.select();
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

  /** The row {@link App.addingRow} names, and every row added in its run; plain state. */
  let addingRowId: string | null = null;
  let addingRun: string[] = [];

  /** Starts editing row `id`, just created, as the row being added (continuing a run). */
  function editNewRow(id: string): void {
    if (addingRowId === null) addingRun = [];
    addingRun.push(id);
    addingRowId = id;
    focusRow(id, true);
  }

  function setAddingRow(id: string | null): void {
    addingRowId = id !== null && addingRun.includes(id) ? id : null;
    if (addingRowId === null) addingRun = [];
  }

  /** Creates an empty item after row `item` (outliner Enter) and starts editing it. */
  function addSibling(item: Item): void {
    const def = focusDef();
    const { action, target } = siblingCreate(item);
    const args = { title: '', ...(def ? creationDefaults(def, today()) : {}) };
    const plan = perform(action, target, args);
    if (plan) editNewRow(plan.commands[0]!.id);
  }

  function runEntry(entry: ActionEntry, ref: EntityRef): void {
    if (entry.action === 'task.create') {
      const item = engine.current().items[ref.id];
      if (item) addSibling(item);
      return;
    }
    invoke(entry.action, ref, entry.reorder);
  }

  /**
   * Adds an item from typed `text` where the focused view adds rows (its inline add): the title,
   * plus `+area`, `@person`, and `!date` codes. Bad codes create nothing; the toast says why.
   */
  function addToView(text: string): string | null {
    return addTyped(text, focusDef());
  }

  /** Quick add (contract §10): a task in Inbox, unless a `+area` code says otherwise. */
  function addToInbox(text: string): string | null {
    return addTyped(text, null);
  }

  function addTyped(text: string, def: ViewDef | null): string | null {
    const parsed = parseQuickAdd(text, engine.current(), today());
    if (!parsed.ok) {
      notify(parsed.errors[0]?.message ?? 'Add a title');
      return null;
    }
    const { action, target, args } = quickAddCreate(parsed, def, today());
    const plan = perform(action, target, args);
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
    const rowId = ref.type === 'task' ? ref.id : null;
    switch (id) {
      case 'rename':
        setAddingRow(null);
        focusRow(ref.id, true);
        return;
      case 'note.edit':
        openDialog({ type: 'note', ref });
        return;
      case 'color.set':
        openDialog({ type: 'color', ref });
        return;
      case 'icon.set':
        openDialog({ type: 'icon', ref });
        return;
      case 'avatar.set':
        openDialog({ type: 'avatar', ref });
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
      case 'area.nest':
        openDialog({ type: 'nest', ref });
        return;
      case 'open':
        navigate(entityRoute(ref));
        return;
      case 'child.add': {
        const plan = perform('child.add', ref, { title: '' });
        if (plan) editNewRow(plan.commands[0]!.id);
        return;
      }
      case 'reorder':
        performOnRow(() => perform('reorder', ref, reorder ?? { to: 'up' }), rowId);
        return;
      default:
        performOnRow(() => perform(id, ref, {}), rowId);
    }
  }

  const [addRequest, setAddRequest] = createSignal<{ seq: number } | null>(null);
  let addSeq = 0;

  function requestAdd(): void {
    const def = focusDef();
    if (def && viewPlacement(def)) setAddRequest({ seq: ++addSeq });
    else openDialog({ type: 'quick-add' });
  }

  function finish<A extends EntityActionId>(id: A, ref: EntityRef, args: ArgsOf<A>): void {
    closeDialog();
    const rowId = ref.type === 'task' ? ref.id : null;
    performOnRow(() => perform(id, ref, args), rowId);
  }

  /**
   * "Move to…": the combined picker of `area.move` and `move.under` targets for a task, the
   * "Nest in area…" picker (`area.nest`) for an area.
   */
  function moveTo(ref: EntityRef): void {
    if (ref.type === 'area') {
      invoke('area.nest', ref);
      return;
    }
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
    applyDef,
    saveDraft,
    resetDraft,
    focusQuery,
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
    addingRow: () => addingRowId,
    setAddingRow,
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
