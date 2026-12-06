// Hash routes of the app shell. Each route names the one view the main pane focuses: a saved view,
// an area, project, task, or person (an unsaved focus view, contract §9), or the conflicts list.
import type { EntityRef } from '../actions/index.ts';

export type Route =
  | { type: 'view'; id: string }
  | { type: 'area'; id: string }
  | { type: 'item'; id: string }
  | { type: 'person'; id: string }
  | { type: 'conflicts' };

/** Where an unknown or malformed hash lands. */
export const DEFAULT_ROUTE: Route = { type: 'view', id: 'inbox' };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BY_PREFIX = { v: 'view', a: 'area', i: 'item', p: 'person' } as const;
const PREFIX_OF = { view: 'v', area: 'a', item: 'i', person: 'p' } as const;

/**
 * The route a location hash names: `#/v/<viewId>`, `#/a/<areaId>`, `#/i/<itemId>`,
 * `#/p/<personId>`, or `#/conflicts`. Null for anything else (callers fall back to
 * {@link DEFAULT_ROUTE}). Ids must be contract ids (§1).
 */
export function parseRoute(hash: string): Route | null {
  const path = hash.startsWith('#') ? hash.slice(1) : hash;
  if (path === '/conflicts') return { type: 'conflicts' };
  const match = /^\/([vaip])\/([^/?#]+)$/.exec(path);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[2]!);
  } catch {
    return null;
  }
  if (!ID_RE.test(id)) return null;
  return { type: BY_PREFIX[match[1] as keyof typeof BY_PREFIX], id };
}

/** The hash for a route, `#` included. */
export function formatRoute(route: Route): string {
  if (route.type === 'conflicts') return '#/conflicts';
  return `#/${PREFIX_OF[route.type]}/${encodeURIComponent(route.id)}`;
}

/** The route that opens an area, project, task, or person as the focused view. */
export function entityRoute(ref: EntityRef): Route {
  switch (ref.type) {
    case 'area':
      return { type: 'area', id: ref.id };
    case 'person':
      return { type: 'person', id: ref.id };
    case 'project':
    case 'task':
      return { type: 'item', id: ref.id };
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  if (a.type === 'conflicts' || b.type === 'conflicts') return a.type === b.type;
  return a.type === b.type && a.id === b.id;
}

/**
 * The bearer token in a `#token=<token>` fragment (contract §5 "Auth"; `localaction serve` prints
 * that URL), or null when the hash carries none. The app reads it once and strips it.
 */
export function fragmentToken(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!fragment.startsWith('token=') && !fragment.includes('&token=')) return null;
  const token = new URLSearchParams(fragment).get('token');
  return token ? token : null;
}
