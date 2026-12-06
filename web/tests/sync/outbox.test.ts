import { describe, expect, test } from 'bun:test';
import type { PushResult } from '../../src/contract.ts';
import { Outbox, type OutboxEntry } from '../../src/sync/outbox.ts';

const ME = 'client-me';

function entry(client_seq: number): OutboxEntry {
  return {
    client_seq,
    command: { op: 'delete', table: 'items', id: `row-${client_seq}` },
    issued_at: '2026-12-06T09:00:00.000Z',
  };
}

function outbox(...seqs: number[]): Outbox {
  const o = new Outbox();
  for (const seq of seqs) o.add(entry(seq));
  return o;
}

const applied = (client_seq: number, seq: number, duplicate = false): PushResult => ({
  client_seq,
  status: 'applied',
  seq,
  ...(duplicate ? { duplicate } : {}),
});

const seqs = (o: Outbox): number[] => o.entries.map((e) => e.client_seq);

describe('ack rule (§5)', () => {
  test('entries replay in client_seq order whatever order they arrive in', () => {
    expect(seqs(outbox(3, 1, 2))).toEqual([1, 2, 3]);
  });

  test('a push result ahead of the base cursor does not retire; the feed change does', () => {
    const o = outbox(1, 2);
    const outcome = o.onPushResults([applied(1, 43), applied(2, 44)], 40);
    expect(outcome).toEqual({ retired: [], rejected: [] });
    expect(seqs(o)).toEqual([1, 2]);
    expect(o.unacked(100)).toEqual([]);
    // Someone else's change with the same client_seq is not ours.
    expect(o.onChange({ client_id: 'other', client_seq: 1 }, ME)).toBeNull();
    expect(o.onChange({ client_id: ME, client_seq: 1 }, ME)).toBe(1);
    expect(seqs(o)).toEqual([2]);
  });

  test('the cursor reaching an acknowledged seq retires it (a snapshot may skip the event)', () => {
    const o = outbox(1, 2, 3);
    o.onPushResults([applied(1, 43), applied(2, 50)], 40);
    expect(o.onCursor(45)).toEqual([1]);
    expect(o.onSnapshot(60)).toEqual([2]);
    expect(seqs(o)).toEqual([3]);
  });

  test('applied at or below the cursor retires at once; duplicates count as applied', () => {
    const o = outbox(1, 2);
    const outcome = o.onPushResults([applied(1, 40, true), applied(2, 41)], 40);
    expect(outcome.retired).toEqual([1]);
    expect(seqs(o)).toEqual([2]);
    expect(o.onPushResults([applied(2, 41, true)], null).retired).toEqual([]);
  });

  test('the feed may deliver before the push response arrives', () => {
    const o = outbox(1);
    o.onChange({ client_id: ME, client_seq: 1 }, ME);
    expect(o.onPushResults([applied(1, 43)], 43)).toEqual({ retired: [], rejected: [] });
    expect(seqs(o)).toEqual([]);
  });

  test('rejected results leave for the rejected list at once', () => {
    const o = outbox(1, 2, 3);
    const error = { code: 'bad_value' as const, message: 'title must be a string' };
    const outcome = o.onPushResults(
      [applied(1, 7), { client_seq: 2, status: 'rejected', error }, applied(3, 8)],
      0,
    );
    expect(outcome.rejected).toEqual([{ ...entry(2), error }]);
    expect(seqs(o)).toEqual([1, 3]);
  });

  test('unacked batches respect the limit; clearAcks makes acknowledged entries pushable again', () => {
    const o = outbox(1, 2, 3, 4);
    expect(o.unacked(2).map((e) => e.client_seq)).toEqual([1, 2]);
    o.onPushResults([applied(1, 5), applied(2, 6)], 0);
    expect(o.unacked(100).map((e) => e.client_seq)).toEqual([3, 4]);
    o.clearAcks();
    expect(o.unacked(100).map((e) => e.client_seq)).toEqual([1, 2, 3, 4]);
  });
});

describe('storage reloads (other tabs)', () => {
  test('an entry another tab acknowledged stays visible until this tab sees it', () => {
    const o = outbox(1, 2, 3);
    o.onPushResults([applied(1, 10)], 0);
    o.load([entry(1), entry(3), entry(4)], [2]);
    // 2 was rejected elsewhere: gone at once. 4 is new. 1 keeps its ack.
    expect(seqs(o)).toEqual([1, 3, 4]);
    expect(o.unacked(100).map((e) => e.client_seq)).toEqual([3, 4]);
    o.load([entry(4)], []);
    // 1 and 3 were retired by another tab's feed: still replayed, no longer pending or pushed.
    expect(seqs(o)).toEqual([1, 3, 4]);
    expect(o.size).toBe(1);
    expect(o.unacked(100).map((e) => e.client_seq)).toEqual([4]);
    expect(o.onChange({ client_id: ME, client_seq: 3 }, ME)).toBe(3);
    expect(o.onSnapshot(0)).toEqual([1]);
    expect(seqs(o)).toEqual([4]);
  });

  test('a reload that read storage before this tab deleted an entry does not resurrect it', () => {
    const o = outbox(1, 2);
    o.onChange({ client_id: ME, client_seq: 1 }, ME);
    o.load([entry(1), entry(2)], []);
    expect(seqs(o)).toEqual([2]);
  });
});
