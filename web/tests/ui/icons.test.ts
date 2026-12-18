import { describe, expect, test } from 'bun:test';
import { AREA_ICONS } from '../../src/contract.ts';

describe('area icons', () => {
  test('every contract icon has a symbol in the sprite', async () => {
    const sprite = await Bun.file(new URL('../../public/icons.svg', import.meta.url)).text();
    const missing = AREA_ICONS.filter((icon) => !sprite.includes(`id="area-${icon.id}-icon"`));
    expect(missing).toEqual([]);
  });
});
