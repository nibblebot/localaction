// The searchable list behind the palette and the pickers: an ARIA combobox (the text field keeps
// focus) driving a listbox through aria-activedescendant. Options may be grouped under headings.
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import type { Person } from '../contract.ts';
import Avatar from './Avatar.tsx';
import Icon, { type IconName } from './Icon.tsx';
import { comboKeys } from './shortcuts.ts';

export interface ComboOption {
  /** Unique among the options. */
  id: string;
  label: string;
  /** Secondary text (a breadcrumb, the target's name). */
  detail?: string;
  /** Options sharing a group appear under one heading, in the order first seen. */
  group?: string;
  /** Shortcut combo to show, e.g. `Mod+k`. */
  combo?: string;
  icon?: IconName;
  /** An area colour shown as a dot instead of an icon. */
  dot?: string | null;
  /** A person shown by their avatar instead of an icon. */
  person?: Pick<Person, 'name' | 'avatar'>;
  run: () => void;
}

export interface ComboboxProps {
  label: string;
  placeholder?: string;
  query: string;
  onQuery: (query: string) => void;
  options: readonly ComboOption[];
  /** Shown when no option matches. */
  empty?: string;
  mac: boolean;
}

/** The display index of the option an event landed in, if any. */
function optionIndex(target: EventTarget | null): number | null {
  const option = target instanceof Element ? target.closest<HTMLElement>('[role="option"]') : null;
  const index = option?.dataset.index;
  return index === undefined ? null : Number(index);
}

interface Group {
  name: string;
  /** Options with their index in display order (grouped), which keyboard movement follows. */
  options: { option: ComboOption; index: number }[];
}

export default function Combobox(props: ComboboxProps) {
  const listId = createUniqueId();
  const optionId = (index: number): string => `${listId}-o${index}`;
  const grouped = createMemo(() => {
    const groups: Group[] = [];
    for (const option of props.options) {
      const name = option.group ?? '';
      let group = groups.find((g) => g.name === name);
      if (!group) {
        group = { name, options: [] };
        groups.push(group);
      }
      group.options.push({ option, index: 0 });
    }
    const ordered: ComboOption[] = [];
    for (const group of groups) {
      for (const entry of group.options) {
        entry.index = ordered.length;
        ordered.push(entry.option);
      }
    }
    return { groups, ordered };
  });
  const [active, setActive] = createSignal((): number => {
    // Reading the options makes every new list start at its first entry (-1: nothing to pick).
    const options = grouped().ordered;
    return options.length > 0 ? 0 : -1;
  });
  createEffect(
    () => active(),
    (index) => {
      document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
    },
  );

  const move = (delta: number): void => {
    const n = grouped().ordered.length;
    if (n === 0) return;
    setActive((i) => (i + delta + n) % n);
  };

  return (
    // The widget handles its keys (from the field, which keeps focus) and pointer picks in one
    // place.
    <div
      class="combobox"
      onKeyDown={(event) => {
        if (event.isComposing) return;
        switch (event.key) {
          case 'ArrowDown':
            event.preventDefault();
            move(1);
            return;
          case 'ArrowUp':
            event.preventDefault();
            move(-1);
            return;
          case 'PageDown':
            event.preventDefault();
            move(Math.min(8, grouped().ordered.length - 1 - active()));
            return;
          case 'PageUp':
            event.preventDefault();
            move(-Math.min(8, active()));
            return;
          case 'Enter':
            event.preventDefault();
            grouped().ordered[active()]?.run();
            return;
        }
      }}
      onMouseDown={(event) => {
        if (optionIndex(event.target) !== null) event.preventDefault();
      }}
      onPointerMove={(event) => {
        const index = optionIndex(event.target);
        if (index !== null) setActive(index);
      }}
      onClick={(event) => {
        const index = optionIndex(event.target);
        if (index !== null) grouped().ordered[index]?.run();
      }}
    >
      <div class="combobox-field">
        <Icon name="search" />
        <input
          type="text"
          role="combobox"
          aria-label={props.label}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active() >= 0 ? optionId(active()) : undefined}
          placeholder={props.placeholder}
          value={props.query}
          autocomplete="off"
          spellcheck={false}
          autofocus
          onInput={(event) => props.onQuery(event.currentTarget.value)}
        />
      </div>
      <div id={listId} role="listbox" aria-label={props.label} class="combobox-list">
        <For each={grouped().groups} keyed={(g) => g.name}>
          {(group) => (
            <div role="group" aria-label={group().name || props.label} class="combobox-group">
              <Show when={group().name}>
                <div class="combobox-heading" aria-hidden="true">
                  {group().name}
                </div>
              </Show>
              <For each={group().options} keyed={(o) => o.option.id}>
                {(entry) => (
                  <div
                    id={optionId(entry().index)}
                    role="option"
                    data-index={entry().index}
                    aria-selected={active() === entry().index ? 'true' : 'false'}
                    class={['combobox-option', { active: active() === entry().index }]}
                  >
                    <Show
                      when={entry().option.dot !== undefined}
                      fallback={
                        <Show
                          when={entry().option.person}
                          fallback={
                            <Show when={entry().option.icon}>
                              {(name) => <Icon name={name()} />}
                            </Show>
                          }
                        >
                          {(person) => <Avatar person={person()} />}
                        </Show>
                      }
                    >
                      <span
                        class="dot"
                        style={{ background: entry().option.dot ?? 'transparent' }}
                        aria-hidden="true"
                      />
                    </Show>
                    <span class="combobox-label">{entry().option.label}</span>
                    <Show when={entry().option.detail}>
                      <span class="combobox-detail">{entry().option.detail}</span>
                    </Show>
                    <Show when={entry().option.combo}>
                      {(combo) => (
                        <span class="keys" aria-hidden="true">
                          <For each={comboKeys(combo(), props.mac)}>
                            {(cap) => <kbd>{cap}</kbd>}
                          </For>
                        </span>
                      )}
                    </Show>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
        <Show when={props.options.length === 0}>
          <p class="combobox-empty">{props.empty ?? 'No matches'}</p>
        </Show>
      </div>
    </div>
  );
}
