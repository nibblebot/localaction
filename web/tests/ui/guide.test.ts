import { describe, expect, test } from 'bun:test';
import type { View } from '../../src/contract.ts';
import { emptyTables } from '../../src/model/tree.ts';
import {
  CARD_GAP,
  CARD_MARGIN,
  DEFAULT_PROGRESS,
  endTour,
  exploredBy,
  FEATURES,
  featureById,
  isFreshDatabase,
  markExplored,
  markTipped,
  NO_TIP,
  parseProgress,
  placeCard,
  recordEvent,
  serializeProgress,
  startTour,
  stepTour,
  textParts,
  tipFor,
  TOUR,
  type Box,
  type FeatureId,
  type GuideEvent,
  type GuideProgress,
} from '../../src/ui/guide.ts';
import { shortcutForAction } from '../../src/ui/shortcuts.ts';
import { STAMP, area, item, person, tablesOf } from '../actions/fixtures.ts';

const progress = (extra: Partial<GuideProgress> = {}): GuideProgress => ({
  ...DEFAULT_PROGRESS,
  ...extra,
});

describe('FEATURES', () => {
  test('every token in every copy resolves, on both platforms', () => {
    for (const feature of FEATURES) {
      for (const copy of [feature.body, feature.touch ?? '']) {
        for (const mac of [false, true]) {
          const parts = textParts(copy, mac);
          for (const part of parts) {
            if ('text' in part) expect(part.text).not.toMatch(/[{}[\]`]/);
            if ('keys' in part) expect(part.keys.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  test('ids are unique and featureById finds each one', () => {
    expect(new Set(FEATURES.map((f) => f.id)).size).toBe(FEATURES.length);
    for (const feature of FEATURES) expect(featureById(feature.id)).toBe(feature);
  });

  test('the tour is the eight basics, in order, ahead of Go further', () => {
    expect(TOUR).toEqual([
      'capture',
      'nest',
      'row-menu',
      'palette',
      'undo',
      'views',
      'areas',
      'sync',
    ]);
    expect(FEATURES.slice(0, TOUR.length).map((f) => f.id)).toEqual([...TOUR]);
    expect(FEATURES.slice(TOUR.length).every((f) => f.tier === 'more')).toBe(true);
  });

  test('a wide-only feature has no narrow anchor', () => {
    for (const feature of FEATURES.filter((f) => f.wideOnly)) {
      expect(feature.anchors.narrow).toEqual([]);
    }
  });

  test('the nest step rings the add field first, then a row', () => {
    const expected = ['#inline-add', '[role="treeitem"]'];
    expect(featureById('nest').anchors).toEqual({ wide: expected, narrow: expected });
  });
});

describe('textParts', () => {
  test('text, shortcut keycaps, literal combos, and code', () => {
    const copy = 'Press {palette} or [Shift+Tab], then run `ls`.';
    expect(textParts(copy, false)).toEqual([
      { text: 'Press ' },
      { keys: ['Ctrl', 'K'] },
      { text: ' or ' },
      { keys: ['Shift', 'Tab'] },
      { text: ', then run ' },
      { code: 'ls' },
      { text: '.' },
    ]);
    expect(textParts(copy, true)).toEqual([
      { text: 'Press ' },
      { keys: ['⌘', 'K'] },
      { text: ' or ' },
      { keys: ['⇧', 'Tab'] },
      { text: ', then run ' },
      { code: 'ls' },
      { text: '.' },
    ]);
  });

  test("a shortcut token shows the shortcut's first combo", () => {
    expect(textParts('{row-menu}', false)).toEqual([{ keys: ['Shift', 'F10'] }]);
  });

  test('plain text is one part; empty text none', () => {
    expect(textParts('No tokens here.', false)).toEqual([{ text: 'No tokens here.' }]);
    expect(textParts('', false)).toEqual([]);
  });

  test('an unknown shortcut token throws', () => {
    expect(() => textParts('Press {new_task}.', false)).toThrow('new_task');
  });
});

describe('exploredBy', () => {
  const cases: [GuideEvent, FeatureId[]][] = [
    [{ type: 'action', id: 'task.create' }, ['capture']],
    [{ type: 'action', id: 'child.add' }, ['nest']],
    [{ type: 'action', id: 'person.create' }, ['people']],
    [{ type: 'action', id: 'restore' }, ['trash']],
    [{ type: 'action', id: 'complete' }, []],
    [{ type: 'dialog', dialog: 'menu' }, ['row-menu']],
    [{ type: 'dialog', dialog: 'help' }, ['shortcuts']],
    [{ type: 'dialog', dialog: 'date' }, []],
    [{ type: 'dialog', dialog: 'constructor' }, []],
    [{ type: 'route', route: { type: 'item', id: 'p1' } }, ['focus']],
    [{ type: 'route', route: { type: 'person', id: 'ann' } }, ['focus']],
    [{ type: 'route', route: { type: 'view', id: 'trash' } }, ['trash']],
    [{ type: 'route', route: { type: 'view', id: 'inbox' } }, []],
    [{ type: 'route', route: { type: 'view', id: 'logbook' } }, ['done']],
    [
      {
        type: 'route',
        route: {
          type: 'query',
          def: {
            scope: { type: 'area', id: 'home' },
            filter: { status: ['open', 'backlog', 'done'] },
            group_by: 'status',
            sort: 'position',
          },
          base: { type: 'area', id: 'home' },
        },
      },
      ['done'],
    ],
    [
      {
        type: 'route',
        route: {
          type: 'query',
          def: { scope: { type: 'all' }, filter: {}, group_by: 'none', sort: 'position' },
          base: null,
        },
      },
      [],
    ],
    [{ type: 'route', route: { type: 'conflicts' } }, ['conflicts']],
    [{ type: 'undo' }, ['undo']],
  ];
  for (const [event, features] of cases) {
    test(`${JSON.stringify(event)} → [${features.join(', ')}]`, () => {
      expect(exploredBy(event)).toEqual(features);
    });
  }
});

describe('parseProgress / serializeProgress', () => {
  test('nothing stored, bad JSON, not an object, or another version: defaults', () => {
    for (const raw of [null, '', '{', 'null', '[]', '1', '"x"', '{}', '{"v":2,"welcomed":true}']) {
      expect(parseProgress(raw)).toEqual(DEFAULT_PROGRESS);
    }
  });

  test('a field of the wrong type falls back to its default alone', () => {
    const raw = JSON.stringify({
      v: 1,
      welcomed: true,
      tour: '2',
      explored: 'capture',
      tipped: { undo: true },
      tips: 0,
    });
    expect(parseProgress(raw)).toEqual(progress({ welcomed: true }));
  });

  test('the tour index must be a step or the finish card', () => {
    const tourOf = (tour: unknown) => parseProgress(JSON.stringify({ v: 1, tour })).tour;
    expect(tourOf(0)).toBe(0);
    expect(tourOf(TOUR.length)).toBe(TOUR.length);
    expect(tourOf(TOUR.length + 1)).toBeNull();
    expect(tourOf(-1)).toBeNull();
    expect(tourOf(1.5)).toBeNull();
  });

  test('unknown ids and duplicates are dropped, first-seen order kept', () => {
    const raw = JSON.stringify({
      v: 1,
      explored: ['nest', 'bogus', 'capture', 'nest', 3],
      tipped: ['undo', 'nope', 'undo', 'date-set', null],
    });
    const parsed = parseProgress(raw);
    expect(parsed.explored).toEqual(['nest', 'capture']);
    expect(parsed.tipped).toEqual(['undo', 'date-set']);
  });

  test('round-trips through versioned JSON', () => {
    const saved = progress({
      welcomed: true,
      tour: 3,
      explored: ['capture', 'undo'],
      tipped: ['date-set'],
      tips: false,
    });
    const raw = serializeProgress(saved);
    expect(JSON.parse(raw).v).toBe(1);
    expect(parseProgress(raw)).toEqual(saved);
    expect(parseProgress(serializeProgress(DEFAULT_PROGRESS))).toEqual(DEFAULT_PROGRESS);
  });
});

describe('the tour', () => {
  test('startTour shows step 1 and answers the welcome; endTour closes it', () => {
    const started = startTour(progress({ explored: ['dates'] }));
    expect(started).toEqual(progress({ welcomed: true, tour: 0, explored: ['dates'] }));
    expect(endTour(progress({ tour: 4 }))).toEqual(progress({ welcomed: true, tour: null }));
  });

  test('without a tour, events only mark features explored', () => {
    const next = recordEvent(DEFAULT_PROGRESS, { type: 'action', id: 'date.set' });
    expect(next).toEqual(progress({ explored: ['dates'] }));
  });

  test("advances only on the current step's feature", () => {
    const atCapture = startTour(DEFAULT_PROGRESS);
    const elsewhere = recordEvent(atCapture, { type: 'dialog', dialog: 'palette' });
    expect(elsewhere.tour).toBe(0);
    expect(elsewhere.explored).toEqual(['palette']);
    const captured = recordEvent(elsewhere, { type: 'action', id: 'task.create' });
    expect(captured.tour).toBe(1);
    expect(captured.explored).toEqual(['palette', 'capture']);
  });

  test('a step already explored still advances when done again', () => {
    const atPalette = progress({ tour: TOUR.indexOf('palette'), explored: ['palette'] });
    const next = recordEvent(atPalette, { type: 'dialog', dialog: 'palette' });
    expect(next.tour).toBe(TOUR.indexOf('palette') + 1);
    expect(next.explored).toEqual(['palette']);
  });

  test('every step advances on a real event, ending at the finish card and never past it', () => {
    const events: GuideEvent[] = [
      { type: 'action', id: 'task.create' },
      { type: 'action', id: 'indent' },
      { type: 'dialog', dialog: 'menu' },
      { type: 'dialog', dialog: 'palette' },
      { type: 'undo' },
      { type: 'dialog', dialog: 'view-editor' },
      { type: 'action', id: 'area.create' },
      { type: 'dialog', dialog: 'sync' },
    ];
    let state = startTour(DEFAULT_PROGRESS);
    for (const [step, event] of events.entries()) {
      expect(state.tour).toBe(step);
      state = recordEvent(state, event);
    }
    expect(state.tour).toBe(TOUR.length);
    expect(state.explored).toEqual([...TOUR]);
    expect(recordEvent(state, { type: 'dialog', dialog: 'sync' })).toBe(state);
  });

  test('returns the same object when nothing changes', () => {
    const state = progress({ tour: 1, explored: ['capture'] });
    expect(recordEvent(state, { type: 'action', id: 'complete' })).toBe(state);
    expect(recordEvent(state, { type: 'action', id: 'task.create' })).toBe(state);
  });

  test('stepTour clamps to the steps and the finish card, and needs a tour', () => {
    expect(stepTour(DEFAULT_PROGRESS, 1)).toBe(DEFAULT_PROGRESS);
    const first = progress({ tour: 0 });
    expect(stepTour(first, -1)).toBe(first);
    expect(stepTour(first, 1).tour).toBe(1);
    const finish = progress({ tour: TOUR.length });
    expect(stepTour(finish, 1)).toBe(finish);
    expect(stepTour(finish, -1).tour).toBe(TOUR.length - 1);
  });

  test('markExplored and markTipped append once', () => {
    const explored = markExplored(markExplored(DEFAULT_PROGRESS, 'cli'), 'install');
    expect(explored.explored).toEqual(['cli', 'install']);
    expect(markExplored(explored, 'cli')).toBe(explored);
    const tipped = markTipped(DEFAULT_PROGRESS, 'undo');
    expect(tipped.tipped).toEqual(['undo']);
    expect(markTipped(tipped, 'undo')).toBe(tipped);
  });
});

describe('tipFor', () => {
  test('a pointer-performed action tips its shortcut once', () => {
    expect(tipFor(DEFAULT_PROGRESS, 'date.set', true)).toBe('date-set');
    expect(tipFor(markTipped(DEFAULT_PROGRESS, 'date-set'), 'date.set', true)).toBeNull();
  });

  test('actions sharing a shortcut share its tip', () => {
    const tipped = markTipped(DEFAULT_PROGRESS, 'backlog-toggle');
    expect(tipFor(tipped, 'backlog.restore', true)).toBeNull();
  });

  test('tips off or no keyboard layout: no tip', () => {
    expect(tipFor(progress({ tips: false }), 'date.set', true)).toBeNull();
    expect(tipFor(DEFAULT_PROGRESS, 'date.set', false)).toBeNull();
  });

  test('NO_TIP actions never tip, though they have shortcuts', () => {
    for (const id of NO_TIP) {
      expect(shortcutForAction(id)).toBeDefined();
      expect(tipFor(DEFAULT_PROGRESS, id, true)).toBeNull();
    }
  });
});

describe('isFreshDatabase', () => {
  const inbox: View = {
    id: 'inbox',
    name: 'Inbox',
    position: 'a0',
    scope: { type: 'inbox' },
    filter: {},
    group_by: 'none',
    sort: 'position',
    created_at: STAMP,
    updated_at: STAMP,
    deleted_at: null,
  };

  test('views alone leave it fresh', () => {
    const tables = emptyTables();
    tables.views.inbox = inbox;
    expect(isFreshDatabase(tables)).toBe(true);
  });

  test('any area, item, or person row, deleted ones included, makes it not fresh', () => {
    const deleted = { deleted_at: STAMP };
    expect(isFreshDatabase(tablesOf({ areas: [area('a', 'a0', deleted)] }))).toBe(false);
    expect(isFreshDatabase(tablesOf({ items: [item('i', 'a0', deleted)] }))).toBe(false);
    expect(isFreshDatabase(tablesOf({ people: [person('p', deleted)] }))).toBe(false);
  });
});

describe('placeCard', () => {
  const card = { width: 352, height: 200 };
  const desktop = { width: 1280, height: 800 };
  const box = (top: number, left: number, width: number, height: number): Box => ({
    top,
    left,
    width,
    height,
  });

  test('no anchor: docked', () => {
    expect(placeCard(null, card, desktop, 0)).toBeNull();
  });

  test('right of the anchor, top-aligned', () => {
    expect(placeCard(box(100, 200, 240, 32), card, desktop, 0)).toEqual({
      top: 100,
      left: 200 + 240 + CARD_GAP,
    });
  });

  test('right placement clamps its top into the margins above the inset', () => {
    const anchor = box(700, 200, 240, 32);
    expect(placeCard(anchor, card, desktop, 0)?.top).toBe(800 - CARD_MARGIN - 200);
    expect(placeCard(anchor, card, desktop, 100)?.top).toBe(800 - 100 - CARD_MARGIN - 200);
    expect(placeCard(box(-50, 200, 240, 32), card, desktop, 0)?.top).toBe(CARD_MARGIN);
  });

  test('below when the right side is too narrow, left clamped', () => {
    expect(placeCard(box(100, 1000, 200, 32), card, desktop, 0)).toEqual({
      top: 100 + 32 + CARD_GAP,
      left: 1280 - CARD_MARGIN - 352,
    });
  });

  test('above when there is no room below', () => {
    expect(placeCard(box(700, 1000, 200, 32), card, desktop, 0)).toEqual({
      top: 700 - CARD_GAP - 200,
      left: 1280 - CARD_MARGIN - 352,
    });
  });

  test('the covered bottom inset pushes a narrow card above its anchor', () => {
    const phone = { width: 390, height: 844 };
    const narrowCard = { width: 366, height: 180 };
    const field = box(560, 0, 390, 44);
    expect(placeCard(field, narrowCard, phone, 0)).toEqual({
      top: 560 + 44 + CARD_GAP,
      left: CARD_MARGIN,
    });
    expect(placeCard(field, narrowCard, phone, 64)).toEqual({
      top: 560 - CARD_GAP - 180,
      left: CARD_MARGIN,
    });
  });

  test('nothing fits: docked', () => {
    const small = { width: 400, height: 400 };
    const middle = box(140, 50, 300, 120);
    expect(placeCard(middle, { width: 300, height: 150 }, small, 0)).toBeNull();
    expect(placeCard(box(0, 0, 10, 10), { width: 300, height: 390 }, small, 0)).toBeNull();
    expect(placeCard(box(0, 0, 10, 10), { width: 390, height: 100 }, small, 0)).toBeNull();
  });
});
