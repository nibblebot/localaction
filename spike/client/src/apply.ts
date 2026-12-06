import type { Command, Row } from './protocol.ts';

export type Tables = Map<string, Map<string, Row>>;

/** Columns an optimistic create starts with; the server's after-image replaces the whole row. */
const defaults: Record<string, (id: string, now: string) => Row> = {
  items: (id, now) => ({
    id,
    title: '',
    parent_id: null,
    position: '',
    status: 'open',
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }),
};

export function tableOf(tables: Tables, name: string): Map<string, Row> {
  let rows = tables.get(name);
  if (!rows) {
    rows = new Map();
    tables.set(name, rows);
  }
  return rows;
}

export function cloneTables(tables: Tables): Tables {
  return new Map([...tables].map(([name, rows]) => [name, new Map(rows)]));
}

/**
 * Optimistic apply: naive and conflict-free. The server resolves conflicts and its rows win, so a
 * command it rejects or resolves differently simply stops showing once retired from the outbox.
 */
export function applyCommand(tables: Tables, cmd: Command, now: string): void {
  const make = defaults[cmd.table];
  if (!make || typeof cmd.id !== 'string') return;
  const rows = tableOf(tables, cmd.table);
  const row = rows.get(cmd.id);
  switch (cmd.op) {
    case 'put':
      rows.set(cmd.id, {
        ...(row ?? make(cmd.id, now)),
        ...cmd.values,
        id: cmd.id,
        updated_at: now,
      });
      return;
    case 'patch':
      if (row) rows.set(cmd.id, { ...row, ...cmd.values, id: cmd.id, updated_at: now });
      return;
    case 'move':
      if (!row) return;
      rows.set(cmd.id, {
        ...row,
        parent_id: cmd.parent_id ?? null,
        ...(cmd.position === undefined ? {} : { position: cmd.position }),
        updated_at: now,
      });
      return;
    case 'delete':
      if (row && row.deleted_at == null)
        rows.set(cmd.id, { ...row, deleted_at: now, updated_at: now });
  }
}
