// Onboarding and feature discovery: the feature catalogue the tour, the Getting started sheet, and
// Show me read; the per-device progress (`localStorage`, never SQLite); shortcut tips; and where a
// coach card goes beside its anchor. Pure: events in, progress out; the app persists it and the
// shell renders the cards.
import type { ActionId } from '../actions/index.ts';
import type { Tables } from '../model/tree.ts';
import type { Route } from './router.ts';
import { comboKeys, SHORTCUTS, shortcutForAction, type ShortcutId } from './shortcuts.ts';

export type FeatureId =
  // basics, in tour order
  | 'capture'
  | 'nest'
  | 'row-menu'
  | 'palette'
  | 'undo'
  | 'views'
  | 'areas'
  | 'sync'
  // go further
  | 'dates'
  | 'backlog'
  | 'done'
  | 'people'
  | 'notes'
  | 'move'
  | 'focus'
  | 'outliner'
  | 'trash'
  | 'conflicts'
  | 'shortcuts'
  | 'install'
  | 'cli';

export type FeatureTier = 'basics' | 'more';

export interface Feature {
  id: FeatureId;
  tier: FeatureTier;
  title: string;
  /**
   * Copy for the wide (keyboard) layout. Tokens: `{shortcut-id}` keycaps of that shortcut's first
   * combo, `[Combo]` literal keycaps (e.g. `[Shift+Tab]`), and `` `code` ``.
   */
  body: string;
  /** Copy for the narrow (touch) layout; falls back to `body`. Same tokens. */
  touch?: string;
  /** Shortcut shown beside the sheet entry (wide layout only). */
  shortcut?: ShortcutId;
  /** CSS selectors for the anchor, first visible match wins; none → an unanchored, docked card. */
  anchors: { wide: readonly string[]; narrow: readonly string[] };
  /** Not offered in the sheet on narrow layouts. */
  wideOnly?: true;
}

const ADD_FIELD = '#inline-add';
const ROW = '[role="treeitem"]';
const ROW_MENU = '[role="treeitem"] .row-menu';
const SEARCH = '[data-guide="search"]';
const MENU = '[data-guide="menu"]';
const TRASH_LINK = '.nav a[href="#/v/trash"]';
const LOGBOOK_LINK = '.nav a[href="#/v/logbook"]';
const DONE_TOGGLE = '#view-query-done';
const SYNC_BADGE = '.sync-badge';

/** The same anchors on both layouts. */
function everywhere(...selectors: string[]): Feature['anchors'] {
  return { wide: selectors, narrow: selectors };
}

/** A sidebar anchor on the wide layout; on the narrow one the sidebar sits behind Menu. */
function sidebar(selector: string): Feature['anchors'] {
  return { wide: [selector], narrow: [MENU] };
}

export const FEATURES: readonly Feature[] = [
  {
    id: 'capture',
    tier: 'basics',
    title: 'Add a task',
    body:
      'Type a task in the add field and press [Enter]. {new-task} jumps here from anywhere, and ' +
      '{quick-add} drops a thought into Inbox from any view.',
    touch:
      'Type a task in the add field and press Enter. Quick add, on the bar below, drops a ' +
      'thought into Inbox from any view.',
    shortcut: 'new-task',
    anchors: everywhere(ADD_FIELD),
  },
  {
    id: 'nest',
    tier: 'basics',
    title: 'Nest rows',
    body:
      'Rows nest to any depth. Add a second task, focus it, and press {indent} to tuck it ' +
      'under the one above; {outdent} brings it back, and {child-add} adds a subtask.',
    touch:
      'Rows nest to any depth. Add a second task, then choose Indent in its actions menu to ' +
      'tuck it under the one above.',
    shortcut: 'indent',
    // The step starts with "Add a second task": ring the add field so the card sits below it,
    // leaving the rows above in view.
    anchors: everywhere(ADD_FIELD, ROW),
  },
  {
    id: 'row-menu',
    tier: 'basics',
    title: 'Row actions',
    body:
      "Each row's actions button lists everything you can do to it — dates, people, notes, " +
      'backlog, moving — with its shortcut. {row-menu} opens it on the focused row.',
    touch:
      "Each row's actions button lists everything you can do to it — dates, people, notes, " +
      'backlog, moving. Tap one to look.',
    shortcut: 'row-menu',
    anchors: everywhere(ROW_MENU),
  },
  {
    id: 'palette',
    tier: 'basics',
    title: 'Search and commands',
    body:
      '{palette} finds any view, area, task, or person, and runs any action by name. Type a few ' +
      'letters and press [Enter].',
    touch: 'Search finds any view, area, task, or person, and runs any action by name.',
    shortcut: 'palette',
    anchors: everywhere(SEARCH),
  },
  {
    id: 'undo',
    tier: 'basics',
    title: 'Undo anything',
    body:
      'Nothing asks “are you sure?”. Deleted rows wait in Trash, and {undo} — or Undo in the ' +
      'message at the bottom — reverses the last change, one step at a time. Try it: complete a ' +
      'task, then undo.',
    touch:
      'Nothing asks “are you sure?”. Deleted rows wait in Trash, and Undo in the message at ' +
      'the bottom reverses the last change, one step at a time. Try it: complete a task, then tap ' +
      'Undo.',
    shortcut: 'undo',
    anchors: everywhere(),
  },
  {
    id: 'views',
    tier: 'basics',
    title: 'Saved views',
    body:
      'Inbox, Today, This Week, Backlog, Logbook, and Trash are saved views. New view builds ' +
      'your own from filters — area, dates, people, status — and keeps its count live.',
    touch:
      'Inbox, Today, This Week, Backlog, Logbook, and Trash are saved views, under Menu. New ' +
      'view there builds your own from filters — area, dates, people, status.',
    anchors: sidebar('[data-guide="views"]'),
  },
  {
    id: 'areas',
    tier: 'basics',
    title: 'Areas',
    body:
      'Areas are the ongoing parts of your life — Home, Work, Health. Tasks live inside them. ' +
      '{new-area} creates one; open it to see everything in it.',
    touch:
      'Areas are the ongoing parts of your life — Home, Work, Health. Tasks live inside them. ' +
      'Create one from Menu.',
    shortcut: 'new-area',
    anchors: sidebar('[data-guide="areas"]'),
  },
  {
    id: 'sync',
    tier: 'basics',
    title: 'Yours, on this device',
    body:
      'Every change is saved on this device first and then synced to your server, so the app ' +
      'keeps working offline. The badge says where things stand; open it to see pending changes.',
    anchors: everywhere(SYNC_BADGE),
  },
  {
    id: 'dates',
    tier: 'more',
    title: 'Dates',
    body:
      'Give a row a date and it shows up in This Week, then Today, as the day comes; past dates ' +
      'stay there, marked overdue.',
    shortcut: 'date-set',
    anchors: everywhere(ROW),
  },
  {
    id: 'backlog',
    tier: 'more',
    title: 'Backlog',
    body:
      "Send what you aren't committing to yet to Backlog; it waits in the Backlog view until you " +
      'bring it back.',
    shortcut: 'backlog-toggle',
    anchors: everywhere(ROW),
  },
  {
    id: 'done',
    tier: 'more',
    title: 'Done items',
    body:
      'Completed rows leave the view. Show done, beside the query, brings them back; the Logbook ' +
      "lists everything you've finished, newest first.",
    anchors: { wide: [DONE_TOGGLE, LOGBOOK_LINK], narrow: [DONE_TOGGLE, MENU] },
  },
  {
    id: 'people',
    tier: 'more',
    title: 'People',
    body:
      'Assign rows to the people involved; each person has a view of their open and backlog ' +
      'items.',
    shortcut: 'assign',
    anchors: sidebar('[data-guide="people"]'),
  },
  {
    id: 'notes',
    tier: 'more',
    title: 'Notes',
    body: 'Every area and task has room for a Markdown note.',
    shortcut: 'note',
    anchors: everywhere(ROW),
  },
  {
    id: 'move',
    tier: 'more',
    title: 'Move',
    body: 'Move rows between areas, back to Inbox, or under another task. Nest an area in another.',
    shortcut: 'move-to',
    anchors: everywhere(ROW),
  },
  {
    id: 'focus',
    tier: 'more',
    title: 'Focus',
    body: 'Open any area, task, or person as the whole view. Save as view keeps it in your views.',
    touch:
      'Open any area, task, or person from its actions menu to make it the whole view. ' +
      'Save as view keeps it in your views.',
    shortcut: 'open',
    anchors: everywhere(ROW),
  },
  {
    id: 'outliner',
    tier: 'more',
    title: 'Outliner typing',
    body:
      'While you add rows, [Enter] starts the next one, [Tab] and [Shift+Tab] indent and ' +
      'outdent, and [Backspace] on an empty title removes the row.',
    touch:
      'While you add rows, Enter starts the next one, and Backspace on an empty title removes ' +
      'the row.',
    anchors: everywhere(ROW),
  },
  {
    id: 'trash',
    tier: 'more',
    title: 'Trash',
    body:
      'Deleted rows wait in Trash with everything inside them; restoring puts them back where ' +
      'they were.',
    shortcut: 'restore',
    anchors: sidebar(TRASH_LINK),
  },
  {
    id: 'conflicts',
    tier: 'more',
    title: 'Conflicts',
    body:
      'When two devices change the same row, the server settles it by fixed rules and lists each ' +
      'decision under Conflicts; nothing is dropped silently.',
    anchors: sidebar('[data-guide="conflicts"]'),
  },
  {
    id: 'shortcuts',
    tier: 'more',
    title: 'Every shortcut',
    body: '{help} lists every key and where it works.',
    shortcut: 'help',
    anchors: { wide: ['[data-guide="help"]'], narrow: [] },
    wideOnly: true,
  },
  {
    id: 'install',
    tier: 'more',
    title: 'Install the app',
    body:
      "Install LocalAction from your browser's menu (Install app, or Add to Home screen) to open " +
      'it like any other app, offline included.',
    anchors: everywhere(),
  },
  {
    id: 'cli',
    tier: 'more',
    title: 'Command line',
    body:
      "The server's binary is also a command line for scripts and agents: `localaction add`, " +
      '`ls`, `show`, `set`, `query`. Run `localaction help` where the server runs.',
    anchors: everywhere(),
  },
];

/** The tour: the basics, in order (8 ids). */
export const TOUR: readonly FeatureId[] = FEATURES.filter((f) => f.tier === 'basics').map(
  (f) => f.id,
);

const BY_ID = new Map<string, Feature>(FEATURES.map((f) => [f.id, f]));
const SHORTCUT_IDS: ReadonlySet<string> = new Set(SHORTCUTS.map((s) => s.id));

export function featureById(id: FeatureId): Feature {
  const feature = BY_ID.get(id);
  if (!feature) throw new Error(`unknown feature ${id}`);
  return feature;
}

function isFeatureId(value: unknown): value is FeatureId {
  return typeof value === 'string' && BY_ID.has(value);
}

function isShortcutId(value: unknown): value is ShortcutId {
  return typeof value === 'string' && SHORTCUT_IDS.has(value);
}

/** What the app reports to the guide. `dialog` is a `DialogState['type']` string. */
export type GuideEvent =
  | { type: 'action'; id: ActionId }
  | { type: 'dialog'; dialog: string }
  | { type: 'route'; route: Route }
  | { type: 'undo' };

const BY_ACTION: Partial<Record<ActionId, FeatureId>> = {
  'task.create': 'capture',
  indent: 'nest',
  outdent: 'nest',
  'child.add': 'nest',
  'area.create': 'areas',
  'date.set': 'dates',
  'backlog.send': 'backlog',
  'backlog.restore': 'backlog',
  'assignee.set': 'people',
  'person.create': 'people',
  'note.edit': 'notes',
  'area.move': 'move',
  'area.nest': 'move',
  'move.under': 'move',
  open: 'focus',
  restore: 'trash',
};

const BY_DIALOG: Record<string, FeatureId> = {
  menu: 'row-menu',
  palette: 'palette',
  'view-editor': 'views',
  sync: 'sync',
  help: 'shortcuts',
  note: 'notes',
};

function exploredByRoute(route: Route): FeatureId | undefined {
  switch (route.type) {
    case 'area':
    case 'item':
    case 'person':
      return 'focus';
    case 'view':
      if (route.id === 'trash') return 'trash';
      return route.id === 'logbook' ? 'done' : undefined;
    case 'query':
      return route.def.filter.status?.includes('done') ? 'done' : undefined;
    case 'conflicts':
      return 'conflicts';
  }
}

/** The features an event counts as exploring. */
export function exploredBy(event: GuideEvent): FeatureId[] {
  let id: FeatureId | undefined;
  switch (event.type) {
    case 'action':
      id = BY_ACTION[event.id];
      break;
    case 'dialog':
      id = Object.hasOwn(BY_DIALOG, event.dialog) ? BY_DIALOG[event.dialog] : undefined;
      break;
    case 'route':
      id = exploredByRoute(event.route);
      break;
    case 'undo':
      id = 'undo';
      break;
  }
  return id === undefined ? [] : [id];
}

export interface GuideProgress {
  /** The welcome was answered (or skipped because the database already had rows). */
  welcomed: boolean;
  /** The tour card shown: an index into TOUR, TOUR.length for the finish card, or null. */
  tour: number | null;
  /** Features used or shown with Show me, in first-explored order, no duplicates. */
  explored: readonly FeatureId[];
  /** Shortcuts whose tip has been shown. */
  tipped: readonly ShortcutId[];
  /** Shortcut tips on. */
  tips: boolean;
}

export const GUIDE_STORAGE_KEY = 'localaction.guide';

const VERSION = 1;

export const DEFAULT_PROGRESS: GuideProgress = {
  welcomed: false,
  tour: null,
  explored: [],
  tipped: [],
  tips: true,
};

/** The stored JSON before validation: any field may be missing or of the wrong type. */
type StoredProgress = Partial<Record<'v' | keyof GuideProgress, unknown>>;

function isTourIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= TOUR.length;
}

/** The known ids of a stored list, first occurrence first; anything else is dropped. */
function knownIds<T>(value: unknown, known: (v: unknown) => v is T): T[] {
  if (!Array.isArray(value)) return [];
  const list: unknown[] = value;
  const ids: T[] = [];
  for (const v of list) if (known(v) && !ids.includes(v)) ids.push(v);
  return ids;
}

/** Tolerant: null, bad JSON, wrong version, or bad fields → defaults per field; unknown ids dropped. */
export function parseProgress(raw: string | null): GuideProgress {
  if (raw === null) return DEFAULT_PROGRESS;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_PROGRESS;
  }
  if (typeof data !== 'object' || data === null || !('v' in data)) return DEFAULT_PROGRESS;
  const stored: StoredProgress = data;
  if (stored.v !== VERSION) return DEFAULT_PROGRESS;
  return {
    welcomed: typeof stored.welcomed === 'boolean' ? stored.welcomed : DEFAULT_PROGRESS.welcomed,
    tour: isTourIndex(stored.tour) ? stored.tour : DEFAULT_PROGRESS.tour,
    explored: knownIds(stored.explored, isFeatureId),
    tipped: knownIds(stored.tipped, isShortcutId),
    tips: typeof stored.tips === 'boolean' ? stored.tips : DEFAULT_PROGRESS.tips,
  };
}

/** `{"v":1,...}` JSON. */
export function serializeProgress(progress: GuideProgress): string {
  const { welcomed, tour, explored, tipped, tips } = progress;
  return JSON.stringify({ v: VERSION, welcomed, tour, explored, tipped, tips });
}

/**
 * Marks `exploredBy(event)` explored; when a tour step shows (tour < TOUR.length) and the event
 * explores TOUR[tour], advances to tour + 1. Returns the same object when nothing changed.
 */
export function recordEvent(progress: GuideProgress, event: GuideEvent): GuideProgress {
  const ids = exploredBy(event);
  let next = progress;
  for (const id of ids) next = markExplored(next, id);
  const { tour } = next;
  if (tour === null) return next;
  const step = TOUR[tour];
  return step !== undefined && ids.includes(step) ? { ...next, tour: tour + 1 } : next;
}

export function markExplored(progress: GuideProgress, id: FeatureId): GuideProgress {
  if (progress.explored.includes(id)) return progress;
  return { ...progress, explored: [...progress.explored, id] };
}

/** welcomed true, tour 0. */
export function startTour(progress: GuideProgress): GuideProgress {
  return { ...progress, welcomed: true, tour: 0 };
}

/** Moves the tour by delta, clamped to 0..TOUR.length; no-op when no tour shows. */
export function stepTour(progress: GuideProgress, delta: 1 | -1): GuideProgress {
  if (progress.tour === null) return progress;
  const tour = Math.min(Math.max(progress.tour + delta, 0), TOUR.length);
  return tour === progress.tour ? progress : { ...progress, tour };
}

/** welcomed true, tour null. */
export function endTour(progress: GuideProgress): GuideProgress {
  return { ...progress, welcomed: true, tour: null };
}

function isEmpty(rows: Record<string, unknown>): boolean {
  for (const id in rows) if (Object.hasOwn(rows, id)) return false;
  return true;
}

/**
 * Whether this database is fresh enough to offer the welcome: no areas, items, or people rows,
 * deleted ones included (views and conflicts don't count).
 */
export function isFreshDatabase(tables: Tables): boolean {
  return isEmpty(tables.areas) && isEmpty(tables.items) && isEmpty(tables.people);
}

/**
 * Actions never tipped: their shortcut is ambiguous (creates map to several keys, `reorder` to Move
 * up and Move down) or the click is the natural path (rename).
 */
export const NO_TIP: readonly ActionId[] = ['rename', 'task.create', 'reorder'];

/**
 * The shortcut to tip after a pointer-performed action, or null: tips on, keyboard layout,
 * `shortcutForAction(id)` exists, action not in {@link NO_TIP}, and that shortcut not yet tipped.
 */
export function tipFor(
  progress: GuideProgress,
  id: ActionId,
  keyboardLayout: boolean,
): ShortcutId | null {
  if (!progress.tips || !keyboardLayout || NO_TIP.includes(id)) return null;
  const shortcut = shortcutForAction(id);
  if (!shortcut || progress.tipped.includes(shortcut.id)) return null;
  return shortcut.id;
}

export function markTipped(progress: GuideProgress, shortcut: ShortcutId): GuideProgress {
  if (progress.tipped.includes(shortcut)) return progress;
  return { ...progress, tipped: [...progress.tipped, shortcut] };
}

export type TextPart = { text: string } | { keys: string[] } | { code: string };

const TOKEN_RE = /\{([^{}]*)\}|\[([^[\]\s]+)\]|`([^`]+)`/g;

/** The keycaps of a `{shortcut-id}` token: its shortcut's first combo. */
function shortcutKeys(id: string, mac: boolean): string[] {
  const combo = isShortcutId(id) ? SHORTCUTS.find((s) => s.id === id)?.keys[0] : undefined;
  if (combo === undefined) throw new Error(`unknown shortcut {${id}} in guide copy`);
  return comboKeys(combo, mac);
}

/**
 * Splits feature copy into parts; keycaps via `comboKeys` from shortcuts.ts. Throws on an unknown
 * `{shortcut-id}` token (copy bug).
 */
export function textParts(text: string, mac: boolean): TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(TOKEN_RE)) {
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    const [token, shortcut, combo, code] = match;
    if (shortcut !== undefined) parts.push({ keys: shortcutKeys(shortcut, mac) });
    else if (combo !== undefined) parts.push({ keys: comboKeys(combo, mac) });
    else if (code !== undefined) parts.push({ code });
    from = match.index + token.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

export interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export const CARD_GAP = 12;
export const CARD_MARGIN = 12;

/**
 * Where the card goes beside `anchor` in a viewport whose bottom `insetBottom` px are covered (the
 * narrow thumb bar). Tries, in order: right of the anchor (fits entirely), below, above; top
 * aligned with the anchor for right, left aligned with the anchor for below/above, each clamped
 * into the margins. Null when there is no anchor or nothing fits — the card then docks (CSS).
 */
export function placeCard(
  anchor: Box | null,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  insetBottom: number,
): { top: number; left: number } | null {
  if (anchor === null) return null;
  const maxLeft = viewport.width - CARD_MARGIN - card.width;
  const maxTop = viewport.height - insetBottom - CARD_MARGIN - card.height;
  if (maxLeft < CARD_MARGIN || maxTop < CARD_MARGIN) return null;
  const place = (top: number, left: number) => ({
    top: Math.min(Math.max(top, CARD_MARGIN), maxTop),
    left: Math.min(Math.max(left, CARD_MARGIN), maxLeft),
  });
  const right = anchor.left + anchor.width + CARD_GAP;
  if (right <= maxLeft) return place(anchor.top, right);
  const below = anchor.top + anchor.height + CARD_GAP;
  if (below <= maxTop) return place(below, anchor.left);
  const above = anchor.top - CARD_GAP - card.height;
  if (above >= CARD_MARGIN) return place(above, anchor.left);
  return null;
}
