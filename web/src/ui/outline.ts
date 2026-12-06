// Shared state of one rendered outline, provided by the view pane to its rows.
import { createContext, type Accessor } from 'solid-js';

/** Done and total live children per item id, for the rows' child counts. */
export type ChildCounts = ReadonlyMap<string, { done: number; total: number }>;

export interface OutlineState {
  /** The row holding the outline's single tab stop (roving focus). */
  tabStop: Accessor<string | null>;
  childCounts: Accessor<ChildCounts>;
}

export const OutlineContext = createContext<OutlineState>();
