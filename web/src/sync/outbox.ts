// The outbox ack rule (contract §5 "Client obligations"), as pure in-memory bookkeeping. The engine
// mirrors removals into IndexedDB; this module decides them.
import type { ApiError, Change, Command, PushResult } from '../contract.ts';

/** A persisted outbox command: `client_seq` was allocated with it in one IndexedDB transaction. */
export interface OutboxEntry {
  client_seq: number;
  command: Command;
  /** Client clock when the command was issued; stamps the optimistic row. */
  issued_at: string;
}

/** A hard-rejected command, kept until the user retries or discards it. */
export interface RejectedEntry extends OutboxEntry {
  error: ApiError;
}

interface Tracked {
  entry: OutboxEntry;
  /** Change seq from an `applied` push result; set until base contains that change. */
  ack?: number;
  /** Removed from storage by another tab's ack; kept visible until this tab's base has it. */
  gone?: true;
}

export interface PushOutcome {
  /** Entries to delete from the outbox now: applied at or below the cursor. */
  retired: number[];
  /** Entries to move to the rejected list. */
  rejected: RejectedEntry[];
}

/**
 * Outbox entries in `client_seq` order with their ack state. An entry leaves when the feed delivers
 * a change carrying its `(client_id, client_seq)`, or when its push result says `applied` with a
 * `seq` at or below the base cursor. Push results never retire an entry ahead of the base: the
 * feed may not have delivered that change yet, and the view would flicker back to the old value.
 */
export class Outbox {
  private tracked: Tracked[] = [];
  /** client_seqs this tab dropped; storage may still list them until its delete commits. */
  private readonly dropped = new Set<number>();

  /** Entries in replay order. */
  get entries(): readonly OutboxEntry[] {
    return this.tracked.map((t) => t.entry);
  }

  /** Entries that still count as pending (not acknowledged elsewhere). */
  get size(): number {
    return this.tracked.filter((t) => !t.gone).length;
  }

  has(clientSeq: number): boolean {
    return this.tracked.some((t) => t.entry.client_seq === clientSeq);
  }

  add(entry: OutboxEntry): void {
    if (this.has(entry.client_seq)) return;
    this.tracked.push({ entry });
    this.tracked.sort((a, b) => a.entry.client_seq - b.entry.client_seq);
  }

  /** Drops entries outright (rejected, or retired by this tab). */
  remove(clientSeqs: Iterable<number>): void {
    const drop = new Set(clientSeqs);
    for (const seq of drop) this.dropped.add(seq);
    this.tracked = this.tracked.filter((t) => !drop.has(t.entry.client_seq));
  }

  /**
   * Replaces the entry set with storage's (another tab changed it). Ack state carries over for
   * entries still stored. An entry this tab holds that storage no longer has was acknowledged by
   * another tab unless it was rejected: it stays visible, marked gone, until this tab's base
   * contains it, so the view does not flicker.
   */
  load(stored: readonly OutboxEntry[], rejected: Iterable<number>): void {
    const rejectedSeqs = new Set(rejected);
    const bySeq = new Map(this.tracked.map((t) => [t.entry.client_seq, t]));
    const next: Tracked[] = [];
    for (const entry of stored) {
      if (this.dropped.has(entry.client_seq)) continue;
      const prior = bySeq.get(entry.client_seq);
      next.push(prior?.ack === undefined || prior.gone ? { entry } : { entry, ack: prior.ack });
    }
    const storedSeqs = new Set(stored.map((e) => e.client_seq));
    for (const t of this.tracked) {
      const seq = t.entry.client_seq;
      if (!storedSeqs.has(seq) && !rejectedSeqs.has(seq)) next.push({ ...t, gone: true });
    }
    next.sort((a, b) => a.entry.client_seq - b.entry.client_seq);
    this.tracked = next;
  }

  /** Up to `limit` entries with no push outcome yet, oldest first. */
  unacked(limit: number): OutboxEntry[] {
    const out: OutboxEntry[] = [];
    for (const t of this.tracked) {
      if (out.length === limit) break;
      if (t.ack === undefined && !t.gone) out.push(t.entry);
    }
    return out;
  }

  /** A feed change entered the base. Returns the client_seq it retires, if it is ours. */
  onChange(change: Pick<Change, 'client_id' | 'client_seq'>, clientId: string): number | null {
    if (change.client_id !== clientId || !this.has(change.client_seq)) return null;
    this.remove([change.client_seq]);
    return change.client_seq;
  }

  /** The base cursor moved (feed or snapshot). Returns the client_seqs it retires. */
  onCursor(cursor: number): number[] {
    const retired = this.tracked
      .filter((t) => t.ack !== undefined && t.ack <= cursor)
      .map((t) => t.entry.client_seq);
    this.remove(retired);
    return retired;
  }

  /** A whole snapshot replaced the base: entries acknowledged elsewhere are in it. */
  onSnapshot(cursor: number): number[] {
    const retired = this.onCursor(cursor);
    const gone = this.tracked.filter((t) => t.gone).map((t) => t.entry.client_seq);
    this.remove(gone);
    return [...retired, ...gone];
  }

  /**
   * Forgets push outcomes (the server was replaced or the cursor reset): every entry is pushed
   * again, and dedupe answers the ones the server already has.
   */
  clearAcks(): void {
    for (const t of this.tracked) delete t.ack;
  }

  /** Settles one push response against the current base cursor. */
  onPushResults(results: readonly PushResult[], cursor: number | null): PushOutcome {
    const outcome: PushOutcome = { retired: [], rejected: [] };
    for (const result of results) {
      const t = this.tracked.find((x) => x.entry.client_seq === result.client_seq);
      if (!t) continue; // the feed already retired it
      if (result.status === 'rejected') {
        outcome.rejected.push({ ...t.entry, error: result.error });
      } else if (cursor !== null && result.seq <= cursor) {
        outcome.retired.push(t.entry.client_seq);
      } else {
        t.ack = result.seq;
      }
    }
    this.remove([...outcome.retired, ...outcome.rejected.map((r) => r.client_seq)]);
    return outcome;
  }
}
