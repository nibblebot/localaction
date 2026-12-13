// Input and result shapes of the view engine (contract §9).
import type { Area, Item, Person, View } from '../contract.ts';

/**
 * The evaluable part of a view: a saved `views` row (assignable as is) or an unsaved focus view.
 */
export type ViewDef = Pick<View, 'scope' | 'filter' | 'group_by' | 'sort'>;

/** Inputs that depend on the viewer rather than the data. */
export interface ViewContext {
  /** The viewer's local day, `YYYY-MM-DD`; derive it with `localDay(new Date())`. */
  today: string;
}

/** A row of one of the entity tables, tagged with its table. */
export type EntityRow =
  | { table: 'areas'; row: Area }
  | { table: 'items'; row: Item }
  | { table: 'people'; row: Person };

/** A displayed item with the displayed items nested under it. */
export interface OutlineNode {
  item: Item;
  /** Displayed items whose nearest displayed ancestor is `item`, in the view's sort order. */
  children: OutlineNode[];
}

/** One non-empty group of top-level rows, in the view's sort order. */
export interface ViewGroup<R> {
  /**
   * Unique within a result and stable for the same `group_by` and `today`:
   * - `none`: `all`
   * - `status`: `open`, `backlog`, `done`
   * - `area`: `inbox`, `area:<area id>`
   * - `date`: `overdue`, `today`, `tomorrow`, the `YYYY-MM-DD` of each day from `today+2` through
   *   `today+6`, `later` (after `today+6`), `none`
   * - `assignee`: `unassigned`, `person:<person id>`
   *
   * Trash results add `areas` and `people` (unless `group_by` is `none`).
   */
  key: string;
  /** Heading to show; null for the single group of `group_by: none`. */
  label: string | null;
  rows: R[];
}

/**
 * What a renderer draws. `outline`: every scope but `trash`; groups hold top-level items with their
 * displayed descendants nested; `header` is the scope's own row for `area`/`item`/`person` scopes
 * (null for `all`/`inbox`, or when the row is missing). `trash`: flat deleted rows of `areas`,
 * `items`, and `people`.
 */
export type ViewResult =
  | { type: 'outline'; header: EntityRow | null; groups: ViewGroup<OutlineNode>[] }
  | { type: 'trash'; groups: ViewGroup<EntityRow>[] };
