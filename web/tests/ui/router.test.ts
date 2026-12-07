import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_ROUTE,
  entityRoute,
  formatRoute,
  fragmentToken,
  parseRoute,
  sameRoute,
  type Route,
} from '../../src/ui/router.ts';
import type { ViewDef } from '../../src/views/index.ts';

const DEF: ViewDef = {
  scope: { type: 'area', id: 'home' },
  filter: { status: ['open'], assignee: ['dad'], text: 'a/b #1 ?x "q" 50%' },
  group_by: 'none',
  sort: '-date',
};

const encoded = (value: unknown): string => encodeURIComponent(JSON.stringify(value));

describe('parseRoute', () => {
  test('every route kind', () => {
    expect(parseRoute('#/v/inbox')).toEqual({ type: 'view', id: 'inbox' });
    expect(parseRoute('#/a/home')).toEqual({ type: 'area', id: 'home' });
    expect(parseRoute('#/i/7f1c0a2e-4b7d-4a8e-9d55-0d6d1d7c9e21')).toEqual({
      type: 'item',
      id: '7f1c0a2e-4b7d-4a8e-9d55-0d6d1d7c9e21',
    });
    expect(parseRoute('#/p/ann_1')).toEqual({ type: 'person', id: 'ann_1' });
    expect(parseRoute('#/conflicts')).toEqual({ type: 'conflicts' });
  });

  test('accepts the hash with or without the leading #', () => {
    expect(parseRoute('/v/today')).toEqual({ type: 'view', id: 'today' });
  });

  test('unknown, malformed, or non-contract ids are null', () => {
    for (const hash of [
      '',
      '#',
      '#/',
      '#/v',
      '#/v/',
      '#/x/inbox',
      '#/v/inbox/extra',
      '#/v/has space',
      '#/v/%E0%A4%A',
      '#/v/a.b',
      `#/v/${'x'.repeat(65)}`,
      '#/conflicts/',
      '#token=abc',
    ]) {
      expect(parseRoute(hash)).toBeNull();
    }
  });

  test('ids are percent-decoded before the id check', () => {
    expect(parseRoute('#/v/in%62ox')).toEqual({ type: 'view', id: 'inbox' });
    expect(parseRoute('#/v/a%2Fb')).toBeNull();
  });

  test('the default route is Inbox', () => {
    expect(DEFAULT_ROUTE).toEqual({ type: 'view', id: 'inbox' });
  });
});

describe('query routes', () => {
  test('a query without a base', () => {
    expect(parseRoute(`#/q/${encoded(DEF)}`)).toEqual({ type: 'query', def: DEF, base: null });
  });

  test('a draft of every base kind', () => {
    for (const [prefix, type] of [
      ['v', 'view'],
      ['a', 'area'],
      ['i', 'item'],
      ['p', 'person'],
    ] as const) {
      expect(parseRoute(`#/${prefix}/x_1/q/${encoded(DEF)}`)).toEqual({
        type: 'query',
        def: DEF,
        base: { type, id: 'x_1' },
      });
    }
  });

  test('the definition is normalised: defaults filled in, only its four keys kept', () => {
    expect(parseRoute(`#/q/${encoded({ scope: { type: 'all' }, name: 'Extra' })}`)).toEqual({
      type: 'query',
      def: { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: 'position' },
      base: null,
    });
  });

  test('malformed JSON, invalid definitions, and bad bases are null', () => {
    for (const hash of [
      '#/q/',
      '#/q/%7B',
      '#/q/%E0%A4%A',
      '#/q/not-json',
      `#/q/${encoded([])}`,
      `#/q/${encoded(null)}`,
      `#/q/${encoded({})}`,
      `#/q/${encoded({ scope: { type: 'area' } })}`,
      `#/q/${encoded({ scope: { type: 'everything' } })}`,
      `#/q/${encoded({ ...DEF, filter: { status: ['later'] } })}`,
      `#/q/${encoded({ ...DEF, filter: { colour: 'red' } })}`,
      `#/q/${encoded({ ...DEF, group_by: 'colour' })}`,
      `#/q/${encoded({ ...DEF, sort: 'size' })}`,
      `#/v/inbox/q/`,
      `#/x/inbox/q/${encoded(DEF)}`,
      `#/v/a.b/q/${encoded(DEF)}`,
      `#/c/q/${encoded(DEF)}`,
      `#/v/inbox/extra/q/${encoded(DEF)}`,
      `#/v/inbox/q/${encoded({ scope: {} })}`,
    ]) {
      expect(parseRoute(hash)).toBeNull();
    }
  });
});

describe('formatRoute', () => {
  test('round-trips through parseRoute', () => {
    const routes: Route[] = [
      { type: 'view', id: 'week' },
      { type: 'area', id: 'a-1' },
      { type: 'item', id: 'i_2' },
      { type: 'person', id: 'P3' },
      { type: 'conflicts' },
      { type: 'query', def: DEF, base: null },
      { type: 'query', def: DEF, base: { type: 'view', id: 'today' } },
      { type: 'query', def: DEF, base: { type: 'person', id: 'dad' } },
    ];
    for (const route of routes) expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(formatRoute({ type: 'item', id: 'x' })).toBe('#/i/x');
    expect(formatRoute({ type: 'conflicts' })).toBe('#/conflicts');
  });

  test('query routes carry the encoded JSON definition after the base', () => {
    expect(formatRoute({ type: 'query', def: DEF, base: null })).toBe(`#/q/${encoded(DEF)}`);
    expect(formatRoute({ type: 'query', def: DEF, base: { type: 'view', id: 'today' } })).toBe(
      `#/v/today/q/${encoded(DEF)}`,
    );
    // Nothing the URL parser would rewrite or read as a path, query, or nested fragment.
    const hash = formatRoute({ type: 'query', def: DEF, base: null });
    expect(hash.slice('#/q/'.length)).not.toMatch(/[\s"{}<>`/?#]/);
  });
});

test('entityRoute maps tasks to item routes', () => {
  expect(entityRoute({ type: 'area', id: 'a' })).toEqual({ type: 'area', id: 'a' });
  expect(entityRoute({ type: 'task', id: 't' })).toEqual({ type: 'item', id: 't' });
  expect(entityRoute({ type: 'person', id: 'u' })).toEqual({ type: 'person', id: 'u' });
});

test('sameRoute', () => {
  expect(sameRoute({ type: 'view', id: 'a' }, { type: 'view', id: 'a' })).toBe(true);
  expect(sameRoute({ type: 'view', id: 'a' }, { type: 'area', id: 'a' })).toBe(false);
  expect(sameRoute({ type: 'conflicts' }, { type: 'conflicts' })).toBe(true);
  expect(sameRoute({ type: 'conflicts' }, { type: 'view', id: 'a' })).toBe(false);
  const query: Extract<Route, { type: 'query' }> = {
    type: 'query',
    def: DEF,
    base: { type: 'view', id: 'a' },
  };
  const reordered: Route = {
    type: 'query',
    def: {
      sort: '-date',
      group_by: 'none',
      filter: { text: 'a/b #1 ?x "q" 50%', assignee: ['dad'], status: ['open'] },
      scope: { id: 'home', type: 'area' },
    },
    base: { type: 'view', id: 'a' },
  };
  expect(sameRoute(query, reordered)).toBe(true);
  expect(sameRoute(query, { type: 'view', id: 'a' })).toBe(false);
  expect(sameRoute({ type: 'view', id: 'a' }, query)).toBe(false);
  expect(sameRoute(query, { ...query, base: null })).toBe(false);
  expect(sameRoute(query, { ...query, base: { type: 'area', id: 'a' } })).toBe(false);
  expect(sameRoute(query, { ...query, def: { ...DEF, sort: 'date' } })).toBe(false);
});

describe('fragmentToken', () => {
  test('reads #token=', () => {
    expect(fragmentToken('#token=abc123')).toBe('abc123');
    expect(fragmentToken('token=abc123')).toBe('abc123');
    expect(fragmentToken('#x=1&token=t%2B1')).toBe('t+1');
  });

  test('null without a token', () => {
    expect(fragmentToken('')).toBeNull();
    expect(fragmentToken('#/v/inbox')).toBeNull();
    expect(fragmentToken('#token=')).toBeNull();
    expect(fragmentToken('#mytoken=abc')).toBeNull();
  });
});
