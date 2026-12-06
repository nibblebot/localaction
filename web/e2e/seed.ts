// Server state for a journey, built by name: `seed.task('Draft')` queues a `put` and remembers the
// new id under its title, so a journey can say `seed.id('Draft')` afterwards.
import { randomUUID } from 'node:crypto';
import type { Command, Values } from '../src/contract.ts';

export class Seed {
  readonly commands: Command[] = [];
  private readonly ids = new Map<string, { table: 'areas' | 'items' | 'people'; id: string }>();

  /** The id of the row created under `name`. */
  id(name: string): string {
    const row = this.ids.get(name);
    if (!row) throw new Error(`seed has no row named ${name}`);
    return row.id;
  }

  area(name: string, values: Values = {}): this {
    return this.put('areas', name, { name, ...values });
  }

  person(name: string): this {
    return this.put('people', name, { name });
  }

  task(title: string, values: Values = {}): this {
    return this.put('items', title, { kind: 'task', title, ...values });
  }

  project(title: string, values: Values = {}): this {
    return this.put('items', title, { kind: 'project', title, ...values });
  }

  /** Moves the row named `name` to Trash. */
  delete(name: string): this {
    const row = this.ids.get(name);
    if (!row) throw new Error(`seed has no row named ${name}`);
    this.commands.push({ op: 'delete', table: row.table, id: row.id });
    return this;
  }

  private put(table: 'areas' | 'items' | 'people', name: string, values: Values): this {
    const id = randomUUID();
    this.ids.set(name, { table, id });
    this.commands.push({ op: 'put', table, id, values });
    return this;
  }
}
