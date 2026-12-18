// Undo (contract §11): inverse commands computed from the pre-action state, and the one undo stack
// the UI wires to Mod+Z and the undo toast.
import type { Command, TableName, Values } from '../contract.ts';
import type { Tables } from '../model/tree.ts';

/**
 * The commands that undo `commands`, computed from `tables` as they were before `commands` ran:
 * `put` → `delete`, `delete` ↔ `restore`, `patch` → `patch` of the same columns back to their
 * previous values, `move` → `move` back to the previous placement and position (an area move that
 * names `parent_id` goes back to the previous parent). Returned in reverse order. Every row a
 * `patch` or `move` names must be in `tables`, and no row may appear twice.
 */
export function invertCommands(tables: Tables, commands: readonly Command[]): Command[] {
  return commands.map((command) => invertCommand(tables, command)).reverse();
}

function invertCommand(tables: Tables, c: Command): Command {
  switch (c.op) {
    case 'put':
    case 'restore':
      return { op: 'delete', table: c.table, id: c.id };
    case 'delete':
      return { op: 'restore', table: c.table, id: c.id };
    case 'patch': {
      const row: object = present(tables[c.table][c.id], c.table, c.id);
      const previous = row as Record<string, unknown>;
      const values: Values = {};
      for (const key of Object.keys(c.values)) values[key] = previous[key] ?? null;
      return { op: 'patch', table: c.table, id: c.id, values };
    }
    case 'move': {
      if (c.table === 'items') {
        const item = present(tables.items[c.id], c.table, c.id);
        return {
          op: 'move',
          table: 'items',
          id: c.id,
          parent_id: item.parent_id,
          area_id: item.area_id,
          position: item.position,
        };
      }
      if (c.table === 'areas') {
        const area = present(tables.areas[c.id], c.table, c.id);
        return 'parent_id' in c
          ? {
              op: 'move',
              table: 'areas',
              id: c.id,
              parent_id: area.parent_id,
              position: area.position,
            }
          : { op: 'move', table: 'areas', id: c.id, position: area.position };
      }
      const row = present(c.table === 'views' ? tables.views[c.id] : undefined, c.table, c.id);
      return { op: 'move', table: c.table, id: c.id, position: row.position };
    }
  }
}

function present<T>(row: T | undefined, table: TableName, id: string): T {
  if (row === undefined) throw new Error(`cannot invert a command on unknown row ${table}/${id}`);
  return row;
}

/** One undoable user action: a label for the toast and the inverse commands to send. */
export interface UndoEntry {
  readonly label: string;
  readonly commands: readonly Command[];
}

/** Immutable LIFO of undo entries, oldest first, holding at most `limit` entries. */
export interface UndoStack {
  readonly limit: number;
  readonly entries: readonly UndoEntry[];
}

export const DEFAULT_UNDO_LIMIT = 100;

/** An empty stack keeping at most `limit` entries (a positive integer). */
export function createUndoStack(limit: number = DEFAULT_UNDO_LIMIT): UndoStack {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`undo limit must be a positive integer, got ${limit}`);
  }
  return { limit, entries: [] };
}

/** A stack with `entry` on top; the oldest entry drops out beyond the limit. */
export function pushUndo(stack: UndoStack, entry: UndoEntry): UndoStack {
  const entries = [...stack.entries, entry];
  return { limit: stack.limit, entries: entries.slice(Math.max(0, entries.length - stack.limit)) };
}

/** The newest entry, if any, and the stack without it. */
export function popUndo(stack: UndoStack): { entry: UndoEntry | undefined; stack: UndoStack } {
  const entry = stack.entries.at(-1);
  if (entry === undefined) return { entry, stack };
  return { entry, stack: { limit: stack.limit, entries: stack.entries.slice(0, -1) } };
}

/** The newest entry without removing it (what the undo toast offers). */
export function peekUndo(stack: UndoStack): UndoEntry | undefined {
  return stack.entries.at(-1);
}

/** An empty stack with the same limit. */
export function clearUndo(stack: UndoStack): UndoStack {
  return { limit: stack.limit, entries: [] };
}
