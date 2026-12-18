import { describe, expect, test } from 'bun:test';
import {
  clampCrop,
  cropKey,
  initialCrop,
  maxZoom,
  MIN_CROP_SIDE,
  moveCrop,
  pinchCrop,
  zoomCrop,
  zoomOf,
  type Crop,
} from '../../src/ui/crop.ts';
import { initials } from '../../src/ui/format.ts';

/** The square lies inside a width×height image and is no smaller than the minimum side allows. */
function expectInside(c: Crop, width: number, height: number): void {
  expect(c.x).toBeGreaterThanOrEqual(0);
  expect(c.y).toBeGreaterThanOrEqual(0);
  expect(c.x + c.size).toBeLessThanOrEqual(width + 1e-9);
  expect(c.y + c.size).toBeLessThanOrEqual(height + 1e-9);
  expect(c.size).toBeGreaterThanOrEqual(Math.min(MIN_CROP_SIDE, width, height) - 1e-9);
}

describe('the crop square', () => {
  test('starts as the largest centred square', () => {
    expect(initialCrop(400, 200)).toEqual({ x: 100, y: 0, size: 200 });
    expect(initialCrop(120, 300)).toEqual({ x: 0, y: 90, size: 120 });
    expect(zoomOf(initialCrop(400, 200), 400, 200)).toBe(1);
  });

  test('moves until an edge stops it', () => {
    const start = initialCrop(400, 200);
    expect(moveCrop(start, 50, 30, 400, 200)).toEqual({ x: 150, y: 0, size: 200 });
    expect(moveCrop(start, 1000, 0, 400, 200)).toEqual({ x: 200, y: 0, size: 200 });
    expect(moveCrop(start, -1000, -5, 400, 200)).toEqual({ x: 0, y: 0, size: 200 });
  });

  test('zooms around its centre, within 1× and the smallest square', () => {
    const zoomed = zoomCrop(initialCrop(400, 200), 2, 400, 200);
    expect(zoomed).toEqual({ x: 150, y: 50, size: 100 });
    expect(zoomOf(zoomed, 400, 200)).toBe(2);
    expect(zoomCrop(zoomed, 0.1, 400, 200)).toEqual({ x: 100, y: 0, size: 200 });
    expect(zoomCrop(zoomed, 1000, 400, 200).size).toBe(MIN_CROP_SIDE);
    expect(maxZoom(400, 200)).toBe(200 / MIN_CROP_SIDE);
  });

  test('zooming out near an edge pulls the square back inside', () => {
    const corner: Crop = { x: 300, y: 100, size: 100 };
    const out = zoomCrop(corner, 1, 400, 200);
    expect(out).toEqual({ x: 200, y: 0, size: 200 });
  });

  test('images smaller than the smallest square still crop to their short side', () => {
    expect(maxZoom(20, 10)).toBe(1);
    expect(clampCrop({ x: -3, y: 4, size: 2 }, 20, 10)).toEqual({ x: 0, y: 0, size: 10 });
  });

  test('a pinch scales the square by the change in finger distance', () => {
    const start = initialCrop(400, 400);
    expect(pinchCrop(start, 100, 200, 400, 400)).toEqual({ x: 100, y: 100, size: 200 });
    expect(pinchCrop(start, 100, 50, 400, 400)).toEqual(start);
    expect(pinchCrop(start, 0, 50, 400, 400)).toBe(start);
  });

  test('keys move by 2% of the side (10% with Shift) and zoom by steps', () => {
    const start: Crop = { x: 100, y: 50, size: 100 };
    expect(cropKey('ArrowRight', false, start, 400, 200)).toEqual({ x: 102, y: 50, size: 100 });
    expect(cropKey('ArrowLeft', true, start, 400, 200)).toEqual({ x: 90, y: 50, size: 100 });
    expect(cropKey('ArrowUp', false, start, 400, 200)).toEqual({ x: 100, y: 48, size: 100 });
    expect(cropKey('ArrowDown', true, start, 400, 200)).toEqual({ x: 100, y: 60, size: 100 });
    const zoomIn = cropKey('+', false, start, 400, 200)!;
    expect(zoomIn.size).toBeLessThan(100);
    expect(cropKey('=', false, start, 400, 200)).toEqual(zoomIn);
    expect(cropKey('-', false, start, 400, 200)!.size).toBeGreaterThan(100);
    expect(cropKey('Enter', false, start, 400, 200)).toBeNull();
  });

  test('no sequence of gestures leaves the image', () => {
    const [w, h] = [640, 480];
    let c = initialCrop(w, h);
    const steps: ((c: Crop) => Crop)[] = [
      (c) => zoomCrop(c, 5, w, h),
      (c) => moveCrop(c, 900, -900, w, h),
      (c) => cropKey('-', true, c, w, h)!,
      (c) => pinchCrop(c, 10, 400, w, h),
      (c) => moveCrop(c, -2000, 2000, w, h),
      (c) => zoomCrop(c, 1, w, h),
    ];
    for (const step of steps) {
      c = step(c);
      expectInside(c, w, h);
    }
  });
});

describe('initials', () => {
  test('first and last word, uppercased; ? when blank', () => {
    expect(initials('Ann Lee Brown')).toBe('AB');
    expect(initials('ann')).toBe('A');
    expect(initials('  zoë   o’neil ')).toBe('ZO');
    expect(initials('   ')).toBe('?');
    expect(initials('😀 Smile')).toBe('😀S');
  });
});
