// The action registry (contract §10, `internal/contract/contract.json`) as journeys check it: a
// journey proves its action reached the server by finding, in the change log, a command from the
// app that has the shape the registry names for that action.
import { expect } from '@playwright/test';
// Node loads e2e modules as native ESM, which needs the attribute (the app's bundler does not).
import contract from '../../internal/contract/contract.json' with { type: 'json' };
import type { Command } from '../src/contract.ts';
import { SEED_CLIENT, type E2EServer } from './server.ts';

/** What the registry says an action sends; null for actions that send nothing (`open`). */
interface CommandShape {
  op: Command['op'];
  table?: string;
  /** Values the command carries (a `move`'s placement fields sit on the command itself). */
  values?: Record<string, unknown>;
  /** The command writes at least one of these columns. */
  columns?: string[];
}

export const REGISTRY = contract.actions as readonly { id: string; command: CommandShape | null }[];

/** The columns a command writes, with their values. */
function written(command: Command): Record<string, unknown> {
  switch (command.op) {
    case 'put':
    case 'patch':
      return command.values;
    case 'move': {
      const { op: _op, table: _table, id: _id, ...placement } = command;
      return placement;
    }
    default:
      return {};
  }
}

function matches(command: Command, shape: CommandShape, expected: Expected): boolean {
  if (command.op !== shape.op) return false;
  const table = expected.table ?? shape.table;
  if (table !== undefined && command.table !== table) return false;
  if (expected.id !== undefined && command.id !== expected.id) return false;
  const values = written(command);
  const has = (want: Record<string, unknown>): boolean =>
    Object.entries(want).every(
      ([key, value]) => Object.hasOwn(values, key) && Object.is(values[key], value),
    );
  if (shape.values && !has(shape.values)) return false;
  if (shape.columns && !shape.columns.some((column) => Object.hasOwn(values, column))) {
    return false;
  }
  return !expected.values || has(expected.values);
}

export interface Expected {
  /** The row the command targets (for creates, the new id is not known up front). */
  id?: string;
  /** For actions whose registry entry names no table. */
  table?: string;
  /** Further values the command must carry. */
  values?: Record<string, unknown>;
}

/** The commands the app (anything but the seed client) has sent, in server order. */
export async function appCommands(server: E2EServer): Promise<Command[]> {
  return (await server.changes()).filter((c) => c.client_id !== SEED_CLIENT).map((c) => c.command);
}

/**
 * Waits until the server's log holds a command from the app with the shape the registry gives
 * action `id` (plus `expected`), and returns it. For an action that sends nothing, checks that the
 * app sent nothing.
 */
export async function expectCommand(
  server: E2EServer,
  id: string,
  expected: Expected = {},
): Promise<Command | null> {
  const entry = REGISTRY.find((a) => a.id === id);
  if (!entry) throw new Error(`no registry action ${id}`);
  const shape = entry.command;
  if (shape === null) {
    expect(await appCommands(server)).toEqual([]);
    return null;
  }
  let found: Command | undefined;
  await expect(async () => {
    const commands = await appCommands(server);
    found = commands.find((command) => matches(command, shape, expected));
    expect(found, `no ${id} command among ${JSON.stringify(commands)}`).toBeDefined();
  }).toPass({ timeout: 10_000 });
  return found!;
}
