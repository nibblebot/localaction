// The photo dialog behind `avatar.set`: pick an image file, place a square over it (drag or arrow
// keys to move; pinch, the wheel, the slider, or +/- to zoom), and save the square, scaled to the
// contract's size, as the person's avatar. Remove clears a photo already set. Nothing leaves the
// browser but the saved square, which goes through the action layer like any other write.
import { createSignal, createUniqueId, onCleanup, Show, useContext } from 'solid-js';
import type { EntityRef } from '../actions/index.ts';
import { AVATAR } from '../contract.ts';
import { AppContext } from './app.ts';
import Avatar from './Avatar.tsx';
import {
  cropKey,
  initialCrop,
  maxZoom,
  moveCrop,
  pinchCrop,
  ZOOM_STEP,
  zoomCrop,
  zoomOf,
  type Crop,
} from './crop.ts';
import Dialog, { DialogHeader } from './Dialog.tsx';
import { rowName } from './format.ts';

interface Source {
  url: string;
  image: HTMLImageElement;
  width: number;
  height: number;
}

/** JPEG qualities tried in turn until the data URL fits the contract's maximum length. */
const QUALITIES = [0.86, 0.72, 0.58, 0.44, 0.3];

/** The square of `image` as a JPEG data URL of the contract's size, or null if none fits. */
function encodeSquare(image: HTMLImageElement, crop: Crop): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR.size;
  canvas.height = AVATAR.size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // JPEG has no alpha: transparent pixels go white rather than black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, AVATAR.size, AVATAR.size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, crop.x, crop.y, crop.size, crop.size, 0, 0, AVATAR.size, AVATAR.size);
  for (const quality of QUALITIES) {
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.length <= AVATAR.max_length) return url;
  }
  return null;
}

const percent = (value: number, of: number): string => `${(value / of) * 100}%`;

export default function AvatarDialog(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const person = () => app.tables.people[props.target.id];
  const name = () => {
    const p = person();
    return p ? rowName(p) : 'Untitled';
  };
  const helpId = createUniqueId();
  const [source, setSource] = createSignal<Source | null>(null);
  const chooseLabel = (): string => (source() ? 'Choose another image' : 'Choose image');
  const [crop, setCropSignal] = createSignal<Crop>({ x: 0, y: 0, size: 1 });
  const [error, setError] = createSignal<string | null>(null);
  // Handlers read the square from here: a signal read right after its write may still be stale
  // until the next flush.
  let current: Crop = { x: 0, y: 0, size: 1 };
  let loaded: Source | null = null;
  let frame: HTMLDivElement | undefined;
  let loadSeq = 0;

  const setCrop = (next: Crop): void => {
    current = next;
    setCropSignal(next);
  };
  const release = (): void => {
    if (loaded) URL.revokeObjectURL(loaded.url);
    loaded = null;
  };
  onCleanup(release);

  async function choose(file: File): Promise<void> {
    const seq = ++loadSeq;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(url);
      if (seq === loadSeq) setError('That file is not an image this browser can open.');
      return;
    }
    if (seq !== loadSeq) {
      URL.revokeObjectURL(url);
      return;
    }
    release();
    loaded = { url, image, width: image.naturalWidth, height: image.naturalHeight };
    setError(null);
    setSource(loaded);
    setCrop(initialCrop(loaded.width, loaded.height));
  }

  function save(): void {
    if (!loaded) return;
    const avatar = encodeSquare(loaded.image, current);
    if (avatar === null) {
      setError('This image could not be saved small enough. Try another one.');
      return;
    }
    app.finish('avatar.set', props.target, { avatar });
  }

  function remove(): void {
    const target = props.target;
    app.closeDialog();
    app.invoke('avatar.clear', target);
  }

  // Pointer gestures on the frame: one pointer drags the square, two pinch it. Each change in the
  // number of pointers restarts the gesture from the square as it is.
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: { crop: Crop; points: Map<number, { x: number; y: number }>; scale: number } | null =
    null;
  const restart = (): void => {
    gesture =
      pointers.size > 0 && frame && loaded
        ? { crop: current, points: new Map(pointers), scale: loaded.width / frame.clientWidth }
        : null;
  };
  const distance = (points: Map<number, { x: number; y: number }>): number => {
    const [a, b] = [...points.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  function onPointerDown(event: PointerEvent): void {
    if (!loaded || pointers.size >= 2) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    (event.currentTarget as HTMLElement).focus();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    restart();
  }
  function onPointerMove(event: PointerEvent): void {
    if (!pointers.has(event.pointerId) || !gesture || !loaded) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { width, height } = loaded;
    if (pointers.size === 1 && gesture.points.size === 1) {
      const start = gesture.points.get(event.pointerId);
      if (!start) return;
      const dx = (event.clientX - start.x) * gesture.scale;
      const dy = (event.clientY - start.y) * gesture.scale;
      setCrop(moveCrop(gesture.crop, dx, dy, width, height));
    } else if (pointers.size === 2 && gesture.points.size === 2) {
      setCrop(pinchCrop(gesture.crop, distance(gesture.points), distance(pointers), width, height));
    }
  }
  function onPointerEnd(event: PointerEvent): void {
    if (!pointers.delete(event.pointerId)) return;
    restart();
  }

  function zoomTo(zoom: number): void {
    if (!loaded) return;
    setCrop(zoomCrop(current, zoom, loaded.width, loaded.height));
  }

  return (
    <Dialog label="Photo" class="sheet small avatar-dialog" onClose={() => app.closeDialog()}>
      <DialogHeader title={`Photo of “${name()}”`} onClose={() => app.closeDialog()} />
      <Show
        when={source()}
        fallback={
          <div class="avatar-current">
            <Show when={person()}>{(p) => <Avatar person={p()} size="large" />}</Show>
            <p class="muted">
              {person()?.avatar
                ? 'Choose an image to replace this photo.'
                : 'Choose an image, then pick the square to show.'}
            </p>
          </div>
        }
      >
        {(src) => (
          <div class="crop-stage">
            <div
              ref={(el) => (frame = el)}
              class="crop-frame"
              role="application"
              tabindex="0"
              aria-roledescription="crop area"
              aria-label="Photo crop"
              aria-describedby={helpId}
              style={{
                'aspect-ratio': `${src().width} / ${src().height}`,
                width: percent(src().width, Math.max(src().width, src().height)),
              }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
              onWheel={(event) => {
                event.preventDefault();
                const zoom = zoomOf(current, src().width, src().height);
                zoomTo(event.deltaY < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP);
              }}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                const next = cropKey(event.key, event.shiftKey, current, src().width, src().height);
                if (next === null) return;
                event.preventDefault();
                setCrop(next);
              }}
            >
              <img src={src().url} alt="" draggable={false} />
              <div
                class="crop-square"
                style={{
                  left: percent(crop().x, src().width),
                  top: percent(crop().y, src().height),
                  width: percent(crop().size, src().width),
                  height: percent(crop().size, src().height),
                }}
              />
            </div>
          </div>
        )}
      </Show>
      <Show when={source()}>
        {(src) => (
          <>
            <p id={helpId} class="muted crop-help">
              Drag the square or use the arrow keys to move it; pinch, scroll, or press + and − to
              zoom.
            </p>
            <label class="field">
              <span>Zoom</span>
              <input
                type="range"
                aria-label="Zoom"
                min="1"
                max={String(maxZoom(src().width, src().height))}
                step="any"
                value={String(zoomOf(crop(), src().width, src().height))}
                onInput={(event) => zoomTo(Number(event.currentTarget.value))}
              />
            </label>
          </>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="field-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <div class="dialog-actions">
        <div class="dialog-actions-start">
          <label class="button file-button">
            <input
              type="file"
              aria-label={chooseLabel()}
              accept="image/*"
              class="visually-hidden"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void choose(file);
              }}
            />
            {chooseLabel()}
          </label>
          <Show when={person()?.avatar && !source()}>
            <button type="button" class="button" onClick={remove}>
              Remove photo
            </button>
          </Show>
        </div>
        <Show when={source()}>
          <button type="button" class="button primary" onClick={save}>
            Save photo
          </button>
        </Show>
      </div>
    </Dialog>
  );
}
