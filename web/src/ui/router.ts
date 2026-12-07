// Hash routes of the app shell. Each route names the one view the main pane focuses: a saved view,
// an area, task, or person (an unsaved focus view, contract §9), a query (an unsaved view
// definition, optionally a draft of one of those), or the conflicts list.
import type { EntityRef } from '../actions/index.ts';
import { sameViewDef, validateViewDef, type ViewDef } from '../views/index.ts';

/** A route whose view a query can edit: a saved view, or an area, task, or person. */
export type BaseRoute =
  | { type: 'view'; id: string }
  | { type: 'area'; id: string }
  | { type: 'item'; id: string }
  | { type: 'person'; id: string };

export type Route =
  | BaseRoute
  /** An unsaved definition; `base` is the view it is a draft of, if any. */
  | { type: 'query'; def: ViewDef; base: BaseRoute | null }
  | { type: 'conflicts' };

/** Where an unknown or malformed hash lands. */
export const DEFAULT_ROUTE: Route = { type: 'view', id: 'inbox' };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BY_PREFIX = { v: 'view', a: 'area', i: 'item', p: 'person' } as const;
const PREFIX_OF = { view: 'v', area: 'a', item: 'i', person: 'p' } as const;

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** The base route `<v|a|i|p>/<id>` names, or null when the id is not a contract id (§1). */
function parseBase(prefix: string, encodedId: string): BaseRoute | null {
  const id = decode(encodedId);
  if (id === null || !ID_RE.test(id)) return null;
  return { type: BY_PREFIX[prefix as keyof typeof BY_PREFIX], id };
}

/** The view definition a query route's JSON holds, or null unless it passes `validateViewDef`. */
function parseDef(encoded: string): ViewDef | null {
  const json = decode(encoded);
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const result = validateViewDef(value);
  return result.ok ? result.def : null;
}

/**
 * The route a location hash names: `#/v/<viewId>`, `#/a/<areaId>`, `#/i/<itemId>`,
 * `#/p/<personId>`, `#/q/<def>` (a query), `#/<v|a|i|p>/<id>/q/<def>` (a draft of that view), or
 * `#/conflicts`. `<def>` is a percent-encoded JSON view definition. Null for anything else
 * (callers fall back to {@link DEFAULT_ROUTE}). Ids must be contract ids (§1), definitions valid.
 */
export function parseRoute(hash: string): Route | null {
  const path = hash.startsWith('#') ? hash.slice(1) : hash;
  if (path === '/conflicts') return { type: 'conflicts' };
  const query = /^\/(?:([vaip])\/([^/?#]+)\/)?q\/(.+)$/.exec(path);
  if (query) {
    const base = query[1] === undefined ? null : parseBase(query[1], query[2]!);
    if (query[1] !== undefined && base === null) return null;
    const def = parseDef(query[3]!);
    return def ? { type: 'query', def, base } : null;
  }
  const match = /^\/([vaip])\/([^/?#]+)$/.exec(path);
  return match ? parseBase(match[1]!, match[2]!) : null;
}

function formatBase(route: BaseRoute): string {
  return `#/${PREFIX_OF[route.type]}/${encodeURIComponent(route.id)}`;
}

/** The hash for a route, `#` included. */
export function formatRoute(route: Route): string {
  switch (route.type) {
    case 'conflicts':
      return '#/conflicts';
    case 'query': {
      const def = `q/${encodeURIComponent(JSON.stringify(route.def))}`;
      return route.base ? `${formatBase(route.base)}/${def}` : `#/${def}`;
    }
    default:
      return formatBase(route);
  }
}

/** The route that opens an area, task, or person as the focused view. */
export function entityRoute(ref: EntityRef): Route {
  switch (ref.type) {
    case 'area':
      return { type: 'area', id: ref.id };
    case 'person':
      return { type: 'person', id: ref.id };
    case 'task':
      return { type: 'item', id: ref.id };
  }
}

function sameBase(a: BaseRoute | null, b: BaseRoute | null): boolean {
  return a === null || b === null ? a === b : a.type === b.type && a.id === b.id;
}

/** Same page: same kind and id; query routes with the same base and an equal definition. */
export function sameRoute(a: Route, b: Route): boolean {
  if (a.type === 'conflicts' || b.type === 'conflicts') return a.type === b.type;
  if (a.type === 'query' || b.type === 'query') {
    return (
      a.type === 'query' &&
      b.type === 'query' &&
      sameBase(a.base, b.base) &&
      sameViewDef(a.def, b.def)
    );
  }
  return sameBase(a, b);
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
