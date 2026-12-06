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

describe('formatRoute', () => {
  test('round-trips through parseRoute', () => {
    const routes: Route[] = [
      { type: 'view', id: 'week' },
      { type: 'area', id: 'a-1' },
      { type: 'item', id: 'i_2' },
      { type: 'person', id: 'P3' },
      { type: 'conflicts' },
    ];
    for (const route of routes) expect(parseRoute(formatRoute(route))).toEqual(route);
    expect(formatRoute({ type: 'item', id: 'x' })).toBe('#/i/x');
    expect(formatRoute({ type: 'conflicts' })).toBe('#/conflicts');
  });
});

test('entityRoute maps projects and tasks to item routes', () => {
  expect(entityRoute({ type: 'area', id: 'a' })).toEqual({ type: 'area', id: 'a' });
  expect(entityRoute({ type: 'project', id: 'p' })).toEqual({ type: 'item', id: 'p' });
  expect(entityRoute({ type: 'task', id: 't' })).toEqual({ type: 'item', id: 't' });
  expect(entityRoute({ type: 'person', id: 'u' })).toEqual({ type: 'person', id: 'u' });
});

test('sameRoute', () => {
  expect(sameRoute({ type: 'view', id: 'a' }, { type: 'view', id: 'a' })).toBe(true);
  expect(sameRoute({ type: 'view', id: 'a' }, { type: 'area', id: 'a' })).toBe(false);
  expect(sameRoute({ type: 'conflicts' }, { type: 'conflicts' })).toBe(true);
  expect(sameRoute({ type: 'conflicts' }, { type: 'view', id: 'a' })).toBe(false);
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
