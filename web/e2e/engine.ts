// Drives the real sync engine inside a page, independent of the app UI: injects the browser bundle
// built by global-setup.ts (inline, so it works offline) and starts an engine on its own IndexedDB
// database, reachable from page scripts as `window.engine`.
import type { Page } from '@playwright/test';
import type { SyncEngine } from '../src/sync/index.ts';

/** Set by global-setup.ts: the engine bundle (support/engine-entry.ts). */
export const ENGINE_ENV = 'LOCALACTION_E2E_ENGINE';

declare global {
  interface Window {
    SyncEngine: typeof SyncEngine;
    engine: SyncEngine;
  }
}

export async function startEngine(page: Page, token: string): Promise<void> {
  const path = process.env[ENGINE_ENV];
  if (!path)
    throw new Error(`${ENGINE_ENV} is not set; run the suite through playwright.config.ts`);
  await page.addScriptTag({ path });
  await page.evaluate(async (token) => {
    window.engine = new window.SyncEngine({ token, dbName: 'localaction-e2e' });
    await window.engine.ready;
  }, token);
}
