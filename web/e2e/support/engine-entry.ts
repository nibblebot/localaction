// Browser bundle entry, built by global-setup.ts: exposes the real sync engine to a page so a test
// can drive it without the app UI (see engine.ts).
import { SyncEngine } from '../../src/sync/index.ts';

Object.assign(globalThis, { SyncEngine });
