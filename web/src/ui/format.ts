// Display helpers: names, date chips, timestamps, and live counts. Pure.
import type { EntityRef } from '../actions/index.ts';
import { COLORS, type Area, type AreaIconId, type Item, type Person } from '../contract.ts';
import {
  addDays,
  isoWeekday,
  isValidDay,
  onlyDone,
  type OutlineNode,
  type ViewDef,
  type ViewResult,
} from '../views/index.ts';
import { areaOutline, areaPath, isAreaInTrash, type Tables } from '../model/tree.ts';
import type { IconName } from './Icon.tsx';

/** A saved view's icon: Inbox and Trash by scope, a check for a view of done items alone. */
export function viewIcon(view: ViewDef): IconName {
  if (view.scope.type === 'inbox') return 'inbox';
  if (view.scope.type === 'trash') return 'trash';
  return onlyDone(view) ? 'check' : 'view';
}

/** The hex of an area colour from the contract palette, or null for none. */
export function colorHex(color: Area['color']): string | null {
  return COLORS.find((c) => c.id === color)?.hex ?? null;
}

/** How an area is marked wherever it appears: its icon in its colour, else its colour dot. */
export interface AreaLook {
  /** `colorHex` of the area colour. */
  hex: string | null;
  icon: AreaIconId | null;
}

export function areaLook(area: Pick<Area, 'color' | 'icon'>): AreaLook {
  return { hex: colorHex(area.color), icon: area.icon };
}

/** What an untitled row shows. */
export const UNTITLED = 'Untitled';

export function itemTitle(item: Pick<Item, 'title'>): string {
  return item.title.trim() === '' ? UNTITLED : item.title;
}

export function rowName(row: Area | Person): string {
  return row.name.trim() === '' ? UNTITLED : row.name;
}

/**
 * An area as a chooser lists it: "Parent › Sub" for a sub-area, so same-named sub-areas of
 * different parents stay apart; a top-level area is just its name.
 */
export function areaLabel(tables: Pick<Tables, 'areas'>, area: Area): string {
  return areaPath(tables.areas, area).map(rowName).join(' › ');
}

/** The areas to choose from: those not in Trash, in outline order (sub-areas after their parent). */
export function liveAreas(tables: Pick<Tables, 'areas'>): Area[] {
  return areaOutline(tables.areas).filter((area) => !isAreaInTrash(tables.areas, area));
}

/**
 * A person's fallback avatar text: the first letters of the first and last words of the name,
 * uppercased ("Ann Lee Brown" → "AB", "ann" → "A"), or "?" for a blank name.
 */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const ends = words.length === 1 ? words : [words[0]!, words[words.length - 1]!];
  // Array.from splits by code point, so a name starting with an emoji or astral letter stays whole.
  return ends
    .map((word) => Array.from(word)[0])
    .join('')
    .toLocaleUpperCase();
}

/** The ref an item is addressed by in actions: every item is a task. */
export function itemRef(item: Pick<Item, 'id'>): EntityRef {
  return { type: 'task', id: item.id };
}

/** The display name of an entity ref, or null when the row is gone. */
export function refName(tables: Tables, ref: EntityRef): string | null {
  switch (ref.type) {
    case 'area': {
      const area = tables.areas[ref.id];
      return area ? areaLabel(tables, area) : null;
    }
    case 'person': {
      const person = tables.people[ref.id];
      return person ? rowName(person) : null;
    }
    case 'task': {
      const item = tables.items[ref.id];
      return item ? itemTitle(item) : null;
    }
  }
}

const MONTH_DAY = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const MONTH_DAY_YEAR = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const LONG_DAY = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function utcDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/**
 * A calendar day relative to `today`: Today, Tomorrow, Yesterday, the weekday for the rest of this
 * week, else the month and day (plus the year when it differs).
 */
export function dayLabel(day: string, today: string): string {
  if (!isValidDay(day) || !isValidDay(today)) return day;
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  if (day === addDays(today, -1)) return 'Yesterday';
  const ahead = utcDate(day).getTime() - utcDate(today).getTime();
  const daysAhead = Math.round(ahead / 86_400_000);
  if (daysAhead > 0 && daysAhead < 7 - isoWeekday(today)) return WEEKDAY.format(utcDate(day));
  return day.slice(0, 4) === today.slice(0, 4)
    ? MONTH_DAY.format(utcDate(day))
    : MONTH_DAY_YEAR.format(utcDate(day));
}

const SHORT_DAY = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** A calendar day as weekday, month, and day: "Mon, Dec 7". */
export function shortDayLabel(day: string): string {
  return isValidDay(day) ? SHORT_DAY.format(utcDate(day)) : day;
}

/** A calendar day in full, for accessible names: "Monday, December 7, 2026". */
export function longDayLabel(day: string): string {
  return isValidDay(day) ? LONG_DAY.format(utcDate(day)) : day;
}

/** An open or backlog item whose date has passed. */
export function isOverdue(item: Pick<Item, 'date' | 'status'>, today: string): boolean {
  return item.date !== null && item.status !== 'done' && item.date < today;
}

const TIMESTAMP = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** A server timestamp (RFC 3339) in the viewer's zone, e.g. "Dec 6, 9:30 AM". */
export function timestampLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : TIMESTAMP.format(date);
}

/**
 * The live count of displayed outline rows (nested included) shown beside a group: done rows count
 * only when the view asks for done items explicitly (a status filter listing `done`).
 */
export function nodesCount(nodes: readonly OutlineNode[], def: ViewDef): number {
  const withDone = def.filter.status?.includes('done') ?? false;
  let n = 0;
  for (const node of nodes) {
    if (withDone || node.item.status !== 'done') n += 1;
    n += nodesCount(node.children, def);
  }
  return n;
}

/** The live count beside a view: its outline rows as {@link nodesCount}; in Trash, every row. */
export function resultCount(result: ViewResult, def: ViewDef): number {
  if (result.type === 'trash') return result.groups.reduce((n, g) => n + g.rows.length, 0);
  return result.groups.reduce((n, g) => n + nodesCount(g.rows, def), 0);
}
