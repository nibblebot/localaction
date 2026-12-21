import { describe, expect, test } from 'bun:test';
import { AREA_ICONS } from '../../src/contract.ts';
import { ICON_CHOICES, searchIcons } from '../../src/ui/iconSearch.ts';

const lucideNodes = (await Bun.file(
  new URL('../../node_modules/lucide-static/icon-nodes.json', import.meta.url),
).json()) as Record<string, unknown>;

describe('area icons', () => {
  test('contract icons are the canonical installed Lucide set', () => {
    const expected = Object.keys(lucideNodes).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(AREA_ICONS.map((icon) => icon.id)).toEqual(expected);
  });

  test('every contract icon has a symbol in the Lucide sprite', async () => {
    const sprite = await Bun.file(new URL('../../public/lucide.svg', import.meta.url)).text();
    const symbols = new Set(Array.from(sprite.matchAll(/<symbol id="([^"]+)"/g), (m) => m[1]));
    expect(AREA_ICONS.filter((icon) => !symbols.has(icon.id))).toEqual([]);
    expect(symbols.size).toBe(AREA_ICONS.length);
  });

  test('every contract icon has picker keywords and choices', async () => {
    const keywords = (await Bun.file(
      new URL('../../src/lucide-keywords.json', import.meta.url),
    ).json()) as Record<string, string>;
    expect(Object.keys(keywords).sort()).toEqual(AREA_ICONS.map((icon) => icon.id).sort());
    expect(ICON_CHOICES.map((icon) => icon.id)).toEqual(AREA_ICONS.map((icon) => icon.id));
  });

  test('search matches labels and Lucide tags, best match first', () => {
    expect(searchIcons('')).toHaveLength(AREA_ICONS.length);
    expect(searchIcons('sparkles')[0]?.id).toBe('sparkles');
    expect(searchIcons('house')[0]?.id).toBe('house');
    expect(searchIcons('money').some((icon) => icon.id === 'circle-dollar-sign')).toBe(true);
  });
});
