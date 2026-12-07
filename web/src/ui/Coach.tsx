// The onboarding coach: one non-modal card — the welcome offer, a tour step, the tour's finish, or
// a Show me spotlight — placed beside the real element it is about, with an accent ring around that
// element. Not a <dialog>: tour steps ask for shortcuts, and the shell ignores keys inside dialogs.
// It hides while a modal dialog is open, lifts the toast clear of itself (`--coach-clearance`), and
// the tour advances itself as the app records events.
import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
  useContext,
} from 'solid-js';
import { AppContext } from './app.ts';
import { featureById, placeCard, textParts, TOUR, type Box, type FeatureId } from './guide.ts';
import Icon from './Icon.tsx';

type Card =
  | { kind: 'welcome' }
  | { kind: 'step'; index: number; id: FeatureId }
  | { kind: 'finish' }
  | { kind: 'spotlight'; id: FeatureId };

const WELCOME_TEXT =
  'Everything you add is saved on this device first and synced to your server. The tour takes ' +
  'two minutes, and you try each feature as you go; Getting started brings it back any time.';
const FINISH_WIDE = 'Press {help} for every shortcut. Getting started lists more to explore.';
const FINISH_NARROW =
  'Menu holds your views, areas, and people. Getting started lists more to explore.';
/** The ring's distance from the anchor's edges, px. */
const RING_GAP = 4;
/** How far above the bottom (or the thumb bar) the toast reaches, px: a card there lifts it. */
const TOAST_ZONE = 96;
/** The gap between a lifted toast and the card, px. */
const TOAST_GAP = 8;
const CLEARANCE = '--coach-clearance';

function cardKey(card: Card): string {
  switch (card.kind) {
    case 'step':
      return `step:${card.index}`;
    case 'spotlight':
      return `spotlight:${card.id}`;
    default:
      return card.kind;
  }
}

/** Equal boxes or positions, so tracking writes its signals only when something moved. */
function sameRect<T extends { top: number; left: number; width?: number; height?: number }>(
  a: T | null,
  b: T | null,
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height)
  );
}

/** The first rendered element matching the selectors, in order. */
function findAnchor(selectors: readonly string[]): HTMLElement | null {
  for (const selector of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return el;
    }
  }
  return null;
}

/** Feature copy: text, a keycap per key, and code. */
export function GuideText(props: { text: string }) {
  const app = useContext(AppContext);
  return (
    <For each={textParts(props.text, app.mac)}>
      {(part) =>
        'keys' in part ? (
          <span class="keys">
            <For each={part.keys}>{(cap) => <kbd>{cap}</kbd>}</For>
          </span>
        ) : 'code' in part ? (
          <code>{part.code}</code>
        ) : (
          part.text
        )
      }
    </For>
  );
}

export default function Coach() {
  const app = useContext(AppContext);
  const titleId = createUniqueId();
  let section!: HTMLElement;
  let title!: HTMLHeadingElement;

  // Precedence: a spotlight, then the tour, then the welcome offer.
  const card = createMemo<Card | null>(
    () => {
      const spotlight = app.guide.spotlight();
      if (spotlight !== null) return { kind: 'spotlight', id: spotlight };
      const tour = app.guide.progress().tour;
      if (tour !== null) {
        const id = TOUR[tour];
        return id === undefined ? { kind: 'finish' } : { kind: 'step', index: tour, id };
      }
      return app.guide.welcome() ? { kind: 'welcome' } : null;
    },
    { equals: (a, b) => (a === null || b === null ? a === b : cardKey(a) === cardKey(b)) },
  );
  const hidden = (): boolean => app.dialog() !== null;
  const feature = () => {
    const c = card();
    return c?.kind === 'step' || c?.kind === 'spotlight' ? featureById(c.id) : null;
  };
  const heading = (): string => {
    const c = card();
    if (c?.kind === 'welcome') return 'Welcome to LocalAction';
    if (c?.kind === 'finish') return "You're set";
    return feature()?.title ?? '';
  };
  const text = (): string => {
    const c = card();
    if (c?.kind === 'welcome') return WELCOME_TEXT;
    if (c?.kind === 'finish') return app.narrow() ? FINISH_NARROW : FINISH_WIDE;
    const f = feature();
    if (!f) return '';
    return app.narrow() ? (f.touch ?? f.body) : f.body;
  };
  /** The tour step shown (0-based), or null. */
  const step = (): number | null => {
    const c = card();
    return c?.kind === 'step' ? c.index : null;
  };
  const eyebrow = (): string | null => {
    const index = step();
    return index === null ? null : `Tour · ${index + 1} of ${TOUR.length}`;
  };

  /** Ends the card the way Escape does: the tour ends, the welcome waits, a spotlight closes. */
  const dismiss = (): void => {
    switch (card()?.kind) {
      case 'welcome':
        app.guide.dismissWelcome();
        return;
      case 'spotlight':
        app.guide.closeSpotlight();
        return;
      case 'step':
      case 'finish':
        app.guide.endTour();
    }
  };

  // Focus is never stolen: a new card takes focus only when focus was in the card already (its
  // buttons changed it); otherwise the change is announced.
  let focusAfter = false;
  const act = (fn: () => void) => (): void => {
    focusAfter = section.contains(document.activeElement);
    fn();
  };
  const [announcement, setAnnouncement] = createSignal('');
  let handled: string | null = null;
  createEffect(
    () => {
      const c = card();
      if (c === null) return null;
      return hidden() ? '' : cardKey(c);
    },
    (key) => {
      if (key === null) handled = null;
      if (!key || key === handled) return;
      handled = key;
      const inside = focusAfter || section.contains(document.activeElement);
      focusAfter = false;
      if (key === 'welcome') return;
      if (inside) title.focus();
      else setAnnouncement(eyebrow() ? `${eyebrow()}: ${heading()}` : heading());
    },
  );

  // While a card shows: follow its anchor every frame (it moves as rows change and panes scroll),
  // ring it, and place the card beside it — or dock the card when there is none or nothing fits.
  const [anchor, setAnchor] = createSignal<Box | null>(null, { equals: sameRect });
  const [place, setPlace] = createSignal<{ top: number; left: number } | null>(null, {
    equals: sameRect,
  });
  const position = (): JSX.CSSProperties | undefined => {
    const p = place();
    return p ? { top: `${p.top}px`, left: `${p.left}px` } : undefined;
  };
  createEffect(
    () => (hidden() ? null : card()),
    (current) => {
      if (current === null) {
        setAnchor(null);
        setPlace(null);
        return;
      }
      const anchors =
        current.kind === 'step' || current.kind === 'spotlight'
          ? featureById(current.id).anchors
          : null;
      let scrolled = false;
      let frame = 0;
      let clearance: number | null = null;
      const root = document.documentElement.style;
      const track = (): void => {
        const narrow = app.narrow();
        const el = anchors ? findAnchor(narrow ? anchors.narrow : anchors.wide) : null;
        if (el && !scrolled) {
          el.scrollIntoView({ block: 'nearest' });
          scrolled = true;
        }
        const rect = el?.getBoundingClientRect();
        const box = rect
          ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
          : null;
        const bar = narrow ? document.querySelector('.thumbbar') : null;
        const insetBottom = bar ? Math.max(0, innerHeight - bar.getBoundingClientRect().top) : 0;
        setAnchor(box);
        setPlace(
          placeCard(
            box,
            { width: section.offsetWidth, height: section.offsetHeight },
            { width: document.documentElement.clientWidth, height: innerHeight },
            insetBottom,
          ),
        );
        // The toast stays above the card in z-order but moves up clear of it when they would meet.
        // Lifting it leaves its horizontal extent alone, so the test below cannot oscillate.
        const toast = document.querySelector('.toast')?.getBoundingClientRect();
        const own = section.getBoundingClientRect();
        const lift =
          toast &&
          own.bottom > innerHeight - insetBottom - TOAST_ZONE &&
          own.left < toast.right &&
          own.right > toast.left
            ? Math.round(innerHeight - own.top + TOAST_GAP)
            : null;
        if (lift !== clearance) {
          clearance = lift;
          if (lift === null) root.removeProperty(CLEARANCE);
          else root.setProperty(CLEARANCE, `${lift}px`);
        }
        frame = requestAnimationFrame(track);
      };
      track();
      return () => {
        cancelAnimationFrame(frame);
        root.removeProperty(CLEARANCE);
      };
    },
  );

  return (
    <Show when={card()}>
      {(current) => (
        <>
          <Show when={anchor()}>
            {(box) => (
              <div
                class="coach-ring"
                aria-hidden="true"
                style={{
                  top: `${box().top - RING_GAP}px`,
                  left: `${box().left - RING_GAP}px`,
                  width: `${box().width + 2 * RING_GAP}px`,
                  height: `${box().height + 2 * RING_GAP}px`,
                }}
              />
            )}
          </Show>
          <section
            ref={(el) => (section = el)}
            class={['coach', { docked: place() === null }]}
            style={position()}
            role="dialog"
            aria-modal="false"
            aria-labelledby={titleId}
            hidden={hidden()}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented) return;
              event.preventDefault();
              dismiss();
            }}
          >
            <header class="coach-head">
              <div class="coach-heading">
                <Show when={eyebrow()}>{(label) => <p class="eyebrow">{label()}</p>}</Show>
                <h2 ref={(el) => (title = el)} id={titleId} class="coach-title" tabindex="-1">
                  {heading()}
                </h2>
              </div>
              <Switch>
                <Match when={current().kind === 'step'}>
                  <button
                    type="button"
                    class="icon-button"
                    aria-label="End tour"
                    onClick={() => app.guide.endTour()}
                  >
                    <Icon name="close" />
                  </button>
                </Match>
                <Match when={current().kind === 'spotlight'}>
                  <button
                    type="button"
                    class="icon-button"
                    aria-label="Close"
                    onClick={() => app.guide.closeSpotlight()}
                  >
                    <Icon name="close" />
                  </button>
                </Match>
              </Switch>
            </header>
            <p class="coach-text">
              <GuideText text={text()} />
            </p>
            <div class="dialog-actions">
              <Switch>
                <Match when={current().kind === 'welcome'}>
                  <button type="button" class="button" onClick={() => app.guide.dismissWelcome()}>
                    Not now
                  </button>
                  <button
                    type="button"
                    class="button primary"
                    onClick={act(() => app.guide.startTour())}
                  >
                    Start the tour
                  </button>
                </Match>
                <Match when={current().kind === 'step'}>
                  <Show when={(step() ?? 0) > 0}>
                    <button
                      type="button"
                      class="button"
                      onClick={act(() => app.guide.stepTour(-1))}
                    >
                      Back
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="button primary"
                    onClick={act(() => app.guide.stepTour(1))}
                  >
                    Next
                  </button>
                </Match>
                <Match when={current().kind === 'finish'}>
                  <button
                    type="button"
                    class="button"
                    onClick={() => {
                      app.guide.endTour();
                      app.openDialog({ type: 'guide' });
                    }}
                  >
                    More to explore
                  </button>
                  <button type="button" class="button primary" onClick={() => app.guide.endTour()}>
                    Done
                  </button>
                </Match>
                <Match when={current().kind === 'spotlight'}>
                  <button
                    type="button"
                    class="button primary"
                    onClick={() => app.guide.closeSpotlight()}
                  >
                    Got it
                  </button>
                </Match>
              </Switch>
            </div>
            <p class="visually-hidden" aria-live="polite">
              {announcement()}
            </p>
          </section>
        </>
      )}
    </Show>
  );
}
