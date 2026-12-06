// Wire shapes of the spike protocol: commands up (POST /commands), row changes down (SSE
// GET /changes?after=N), bootstrap via GET /snapshot.

export type Row = { id: string; [column: string]: unknown };

export type Command = {
  client_seq: number;
  op: string;
  table: string;
  id: string;
  values?: Record<string, unknown>;
  parent_id?: string | null;
  position?: string;
};

export type CommandBody = Omit<Command, 'client_seq'>;

export type Result = {
  client_seq?: number;
  status: 'applied' | 'duplicate' | 'rejected';
  seq?: number;
  conflicts?: string[];
  error?: string;
};

export type ChangeEvent = {
  seq: number;
  client_id: string;
  client_seq: number;
  rows: { table: string; row: Row }[];
};

export type Snapshot = { cursor: number; tables: Record<string, Row[]> };

export type SseEvent = { event: string; data: string; id?: string };

/** Parses a text/event-stream body. Read through `fetch` so the request can carry a bearer header. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event: SseEvent = { event: 'message', data: '' };
        const data: string[] = [];
        for (const line of frame.split('\n')) {
          if (line === '' || line.startsWith(':')) continue;
          const colon = line.indexOf(':');
          const field = colon === -1 ? line : line.slice(0, colon);
          const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
          if (field === 'event') event.event = value;
          else if (field === 'data') data.push(value);
          else if (field === 'id') event.id = value;
        }
        if (data.length > 0) yield { ...event, data: data.join('\n') };
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
