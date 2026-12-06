// DOM helpers for keyboard focus in the outline: rows are `[role=treeitem][data-row-id]`, editable
// titles carry `data-edit-id` (rows and the view header alike).
import { flush } from 'solid-js';

const TEXT_INPUT_TYPES: Record<string, true> = {
  text: true,
  search: true,
  email: true,
  url: true,
  tel: true,
  password: true,
  number: true,
  date: true,
  'datetime-local': true,
  month: true,
  week: true,
  time: true,
};

/** True when keys typed at `el` edit text, so shortcuts must leave them alone. */
export function isEditing(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && Object.hasOwn(TEXT_INPUT_TYPES, el.type);
}

/** The outline rows in document order. */
export function outlineRows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('#outline [role="treeitem"]')];
}

function rowElement(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    `#outline [role="treeitem"][data-row-id="${CSS.escape(id)}"]`,
  );
}

/**
 * Focuses row `id` (or its title field with `edit`) once it is rendered: flushes pending Solid
 * updates first, then retries for a few frames while the row mounts. Gives up quietly when the row
 * never shows (a new row the view's filter hides).
 */
export function focusRow(id: string, edit = false): void {
  flush();
  let frames = 0;
  const attempt = (): void => {
    const target = edit
      ? document.querySelector<HTMLInputElement>(`[data-edit-id="${CSS.escape(id)}"]`)
      : rowElement(id);
    if (target) {
      target.focus();
      if (target instanceof HTMLInputElement) {
        const end = target.value.length;
        target.setSelectionRange(end, end);
      }
      target.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (++frames < 10) requestAnimationFrame(attempt);
  };
  attempt();
}

/** The row ids next to `id` (below first, then above), for refocusing when a row disappears. */
export function rowNeighbours(id: string): string[] {
  const rows = outlineRows();
  const at = rows.findIndex((row) => row.dataset.rowId === id);
  if (at < 0) return [];
  // Skip the row's own descendants: they disappear with it.
  const own = rows[at]!;
  const below = rows.slice(at + 1).find((row) => !own.contains(row));
  return [below, rows[at - 1]].flatMap((row) => (row?.dataset.rowId ? [row.dataset.rowId] : []));
}

/**
 * After an action on a row: when focus was lost because the row left the view (completed, moved,
 * deleted), focus the first surviving neighbour.
 */
export function refocusAfter(neighbours: readonly string[]): void {
  flush();
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  for (const id of neighbours) {
    const row = rowElement(id);
    if (row) {
      row.focus();
      return;
    }
  }
  document.getElementById('main')?.focus();
}
