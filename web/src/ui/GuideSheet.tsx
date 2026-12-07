// The Getting started sheet: every feature this layout offers, by tier, with what this device has
// explored, each feature's shortcut and copy, Show me (a spotlight on where it lives), the tour,
// and the shortcut-tips switch.
import { createMemo, For, Show, useContext } from 'solid-js';
import { AppContext } from './app.ts';
import { GuideText } from './Coach.tsx';
import Dialog, { DialogHeader } from './Dialog.tsx';
import { FEATURES, type FeatureTier } from './guide.ts';
import Icon from './Icon.tsx';
import { comboKeys, shortcutById } from './shortcuts.ts';

const TIERS: readonly { tier: FeatureTier; title: string }[] = [
  { tier: 'basics', title: 'Basics' },
  { tier: 'more', title: 'Go further' },
];

export default function GuideSheet() {
  const app = useContext(AppContext);
  const close = (): void => app.closeDialog();
  const offered = createMemo(() => FEATURES.filter((f) => !(f.wideOnly && app.narrow())));
  const explored = createMemo(() => new Set(app.guide.progress().explored));
  return (
    <Dialog label="Getting started" class="sheet guide" onClose={close}>
      <DialogHeader title="Getting started" onClose={close} />
      <p class="muted">
        {`${offered().filter((f) => explored().has(f.id)).length} of ${offered().length} explored`}
      </p>
      <For each={TIERS}>
        {(group) => (
          <section class="guide-group">
            <h3>{group.title}</h3>
            <ul class="guide-list">
              <For each={offered().filter((f) => f.tier === group.tier)}>
                {(feature) => (
                  <li class={['guide-item', { explored: explored().has(feature.id) }]}>
                    <span class="guide-mark">
                      <Icon name="check" />
                    </span>
                    <span class="visually-hidden">
                      {explored().has(feature.id) ? 'Explored' : 'Not explored yet'}
                    </span>
                    <div class="guide-item-text">
                      <div class="guide-item-head">
                        <span class="guide-item-title">{feature.title}</span>
                        <Show when={!app.narrow() && feature.shortcut}>
                          {(id) => (
                            <span class="keys">
                              <For each={comboKeys(shortcutById(id()).keys[0]!, app.mac)}>
                                {(cap) => <kbd>{cap}</kbd>}
                              </For>
                            </span>
                          )}
                        </Show>
                      </div>
                      <p class="hint">
                        <GuideText
                          text={app.narrow() ? (feature.touch ?? feature.body) : feature.body}
                        />
                      </p>
                    </div>
                    <button
                      type="button"
                      class="button small"
                      aria-label={`Show me: ${feature.title}`}
                      onClick={() => app.guide.show(feature.id)}
                    >
                      Show me
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
      <footer class="dialog-actions guide-footer">
        <label class="check-label">
          <input
            type="checkbox"
            aria-label="Show shortcut tips"
            checked={app.guide.progress().tips}
            onChange={(event) => app.guide.setTips(event.currentTarget.checked)}
          />
          Show shortcut tips
        </label>
        <button type="button" class="button primary" onClick={() => app.guide.startTour()}>
          Take the tour
        </button>
      </footer>
    </Dialog>
  );
}
