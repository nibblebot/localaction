import { describe, expect, test } from 'bun:test';
import { actionEntries } from '../../src/ui/entries.ts';
import { areaLabel, liveAreas, refName } from '../../src/ui/format.ts';
import { shortcutForAction } from '../../src/ui/shortcuts.ts';
import { codeCompletion } from '../../src/ui/suggest.ts';
import { STAMP, area, tablesOf } from '../actions/fixtures.ts';

const TODAY = '2026-12-09';

/** Home (Kitchen, Garden, a deleted Shed), Work (its own Garden), Solo, and Archive in Trash. */
function nested() {
  return tablesOf({
    areas: [
      area('home', 'a0', { name: 'Home' }),
      area('work', 'a1', { name: 'Work' }),
      area('kitchen', 'a1', { name: 'Kitchen', parent_id: 'home' }),
      area('garden-h', 'a0', { name: 'Garden', parent_id: 'home' }),
      area('garden-w', 'a0', { name: 'Garden', parent_id: 'work' }),
      area('shed', 'a2', { name: 'Shed', parent_id: 'home', deleted_at: STAMP }),
      area('solo', 'a3', { name: 'Solo' }),
      area('archive', 'a2', { name: 'Archive', deleted_at: STAMP }),
      area('attic', 'a0', { name: 'Attic', parent_id: 'archive' }),
    ],
  });
}

describe('area choosers', () => {
  test('a sub-area is labelled with its parent', () => {
    const t = nested();
    expect(areaLabel(t, t.areas.home!)).toBe('Home');
    expect(areaLabel(t, t.areas['garden-h']!)).toBe('Home › Garden');
    expect(areaLabel(t, t.areas['garden-w']!)).toBe('Work › Garden');
    expect(refName(t, { type: 'area', id: 'kitchen' })).toBe('Home › Kitchen');
  });

  test('live areas run in outline order and leave out Trash, sub-areas of Trash included', () => {
    const t = nested();
    expect(liveAreas(t).map((a) => areaLabel(t, a))).toEqual([
      'Home',
      'Home › Garden',
      'Home › Kitchen',
      'Work',
      'Work › Garden',
      'Solo',
    ]);
  });
});

describe('Nest in area… (the area row and header menu)', () => {
  test('is offered on an area that can nest, with the move shortcut', () => {
    const entries = actionEntries(nested(), { type: 'area', id: 'solo' });
    const nest = entries.find((e) => e.action === 'area.nest');
    expect(nest).toMatchObject({ label: 'Nest in area…', combo: 'm' });
    expect(shortcutForAction('area.nest')?.id).toBe('move-to');
  });

  test('is not offered where the area cannot nest', () => {
    const t = nested();
    // Home has live sub-areas: nesting it would go three levels deep.
    expect(actionEntries(t, { type: 'area', id: 'home' }).map((e) => e.action)).not.toContain(
      'area.nest',
    );
    // A sub-area can still go to the top level or under the other top-level area.
    expect(actionEntries(t, { type: 'area', id: 'kitchen' }).map((e) => e.action)).toContain(
      'area.nest',
    );
  });
});

describe('+area suggestions', () => {
  test('offer sub-areas as "Parent › Sub", after their parent', () => {
    const t = nested();
    const found = codeCompletion('+', 1, t, TODAY);
    expect(found?.suggestions.map((s) => s.label)).toEqual([
      'Home',
      'Home › Garden',
      'Home › Kitchen',
      'Work',
      'Work › Garden',
      'Solo',
      'Inbox',
    ]);
  });

  test('typing a sub-area name finds every one with that name', () => {
    const t = nested();
    const found = codeCompletion('+gar', 4, t, TODAY);
    expect(found?.suggestions.map((s) => s.id)).toEqual(['area:garden-h', 'area:garden-w']);
  });
});
