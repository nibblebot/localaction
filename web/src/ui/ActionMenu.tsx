// The row action menu (the touch path to every action): the target's applicable actions as menu
// items with their shortcuts. Anchored under its button on wide screens, a bottom sheet on narrow.
import type { JSX } from '@solidjs/web';
import { createMemo, For, Show, useContext } from 'solid-js';
import type { EntityRef } from '../actions/index.ts';
import { AppContext } from './app.ts';
import Dialog from './Dialog.tsx';
import { actionEntries } from './entries.ts';
import { refName } from './format.ts';
import { comboKeys } from './shortcuts.ts';

export default function ActionMenu(props: { target: EntityRef; anchor: DOMRect | null }) {
  const app = useContext(AppContext);
  const entries = createMemo(() => actionEntries(app.tables, props.target));
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  let menu!: HTMLDivElement;

  const style = (): JSX.CSSProperties | undefined => {
    const a = props.anchor;
    if (!a || app.narrow()) return undefined;
    const below = window.innerHeight - a.bottom;
    const placement: JSX.CSSProperties = {
      right: `${Math.max(8, window.innerWidth - a.right)}px`,
      'max-height': `${Math.max(below, a.top) - 16}px`,
    };
    if (below >= a.top) placement.top = `${a.bottom + 4}px`;
    else placement.bottom = `${window.innerHeight - a.top + 4}px`;
    return placement;
  };

  const items = (): HTMLButtonElement[] => [
    ...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ];

  return (
    <Dialog
      label={`Actions for “${name()}”`}
      class={['menu-dialog', props.anchor && !app.narrow() ? 'anchored' : 'sheet'].join(' ')}
      style={style()}
      onClose={() => app.closeDialog()}
    >
      <div
        ref={(el) => (menu = el)}
        role="menu"
        tabindex={-1}
        aria-label={`Actions for “${name()}”`}
        class="menu"
        onKeyDown={(event) => {
          const list = items();
          const at = list.indexOf(document.activeElement as HTMLButtonElement);
          let next: number | null = null;
          if (event.key === 'ArrowDown') next = (at + 1) % list.length;
          else if (event.key === 'ArrowUp') next = (at - 1 + list.length) % list.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = list.length - 1;
          if (next === null) return;
          event.preventDefault();
          list[next]?.focus();
        }}
      >
        <p class="menu-title" aria-hidden="true">
          {name()}
        </p>
        <For each={entries()} keyed={(e) => e.key} fallback={<p class="empty">No actions.</p>}>
          {(entry, index) => (
            <button
              type="button"
              role="menuitem"
              class="menu-item"
              autofocus={index() === 0}
              onClick={() => {
                // Read everything before closing: closing unmounts this menu.
                const chosen = entry();
                const target = props.target;
                app.closeDialog();
                app.runEntry(chosen, target);
              }}
            >
              <span>{entry().label}</span>
              <Show when={entry().combo}>
                {(combo) => (
                  <span class="keys" aria-hidden="true">
                    <For each={comboKeys(combo(), app.mac)}>{(cap) => <kbd>{cap}</kbd>}</For>
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </div>
    </Dialog>
  );
}
