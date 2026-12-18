// The avatar crop dialog's geometry: a square over an image, in the image's own pixels. Moving,
// zooming, and keyboard steps all end in `clampCrop`, so the square always lies inside the image
// and never shrinks below the smallest square worth encoding. Pure.

/** A square region of the source image: top-left corner and side, in source pixels. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

/** How far the square may zoom in: its side never drops below this many source pixels. */
export const MIN_CROP_SIDE = 32;

/** The largest zoom for an image: the full short side over the smallest square (at least 1). */
export function maxZoom(width: number, height: number): number {
  return Math.max(1, Math.min(width, height) / MIN_CROP_SIDE);
}

/** The square's zoom: 1 when it spans the image's short side, larger when it is smaller. */
export function zoomOf(crop: Crop, width: number, height: number): number {
  return Math.min(width, height) / crop.size;
}

/** The square kept inside the image, its side between the smallest square and the short side. */
export function clampCrop(crop: Crop, width: number, height: number): Crop {
  const short = Math.min(width, height);
  const size = Math.min(short, Math.max(Math.min(MIN_CROP_SIDE, short), crop.size));
  return {
    x: Math.min(width - size, Math.max(0, crop.x)),
    y: Math.min(height - size, Math.max(0, crop.y)),
    size,
  };
}

/** The dialog's starting square: the largest one, centred. */
export function initialCrop(width: number, height: number): Crop {
  const size = Math.min(width, height);
  return { x: (width - size) / 2, y: (height - size) / 2, size };
}

/** The square moved by (dx, dy) source pixels, stopped at the image's edges. */
export function moveCrop(crop: Crop, dx: number, dy: number, width: number, height: number): Crop {
  return clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy }, width, height);
}

/** The square at `zoom` (see {@link zoomOf}), resized around its centre, then kept inside. */
export function zoomCrop(crop: Crop, zoom: number, width: number, height: number): Crop {
  const size = Math.min(width, height) / Math.min(maxZoom(width, height), Math.max(1, zoom));
  const cx = crop.x + crop.size / 2;
  const cy = crop.y + crop.size / 2;
  return clampCrop({ x: cx - size / 2, y: cy - size / 2, size }, width, height);
}

/** Zoom factor of one keyboard or wheel step. */
export const ZOOM_STEP = 1.1;

/**
 * The square after a key on the crop area: arrows move it by 2% of its side (10% with Shift),
 * `+` / `=` zoom in and `-` zoom out one step. Null for any other key.
 */
export function cropKey(
  key: string,
  shift: boolean,
  crop: Crop,
  width: number,
  height: number,
): Crop | null {
  const step = crop.size * (shift ? 0.1 : 0.02);
  const zoom = zoomOf(crop, width, height);
  switch (key) {
    case 'ArrowLeft':
      return moveCrop(crop, -step, 0, width, height);
    case 'ArrowRight':
      return moveCrop(crop, step, 0, width, height);
    case 'ArrowUp':
      return moveCrop(crop, 0, -step, width, height);
    case 'ArrowDown':
      return moveCrop(crop, 0, step, width, height);
    case '+':
    case '=':
      return zoomCrop(crop, zoom * ZOOM_STEP, width, height);
    case '-':
    case '_':
      return zoomCrop(crop, zoom / ZOOM_STEP, width, height);
    default:
      return null;
  }
}

/**
 * The square after a two-finger pinch: its side scales by `startDistance / distance` from the side
 * it had when the pinch began, so spreading the fingers zooms in.
 */
export function pinchCrop(
  start: Crop,
  startDistance: number,
  distance: number,
  width: number,
  height: number,
): Crop {
  if (startDistance <= 0 || distance <= 0) return start;
  const zoom = zoomOf(start, width, height) * (distance / startDistance);
  return zoomCrop(start, zoom, width, height);
}
