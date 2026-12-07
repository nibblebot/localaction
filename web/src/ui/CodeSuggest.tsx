// Suggestions for the code being typed into an add field (quick add, the view's add field): `+`
// lists the areas, `@` the people, `!` the date words, narrowed as the code grows, and picking one
// completes the code. The field becomes an ARIA combobox that keeps focus and drives the list
// through aria-activedescendant, as in the palette (`Combobox.tsx`); the list shows in flow under
// the field while the caret is in a code.
import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  flush,
  For,
  onSettled,
  Show,
} from 'solid-js';
import type { Tables } from '../model/tree.ts';
import Icon from './Icon.tsx';
import {
  acceptSuggestion,
  codeCompletion,
  type CodeCompletion,
  type CodeSuggestion,
} from './suggest.ts';

/** The list's accessible name per sigil. */
const LIST_NAMES: Record<CodeCompletion['sigil'], string> = {
  '+': 'Areas',
  '@': 'People',
  '!': 'Dates',
};

export interface CodeSuggestOptions {
  /** The field's text: its owner's signal. */
  text: () => string;
  /** Stores new text in the owner's signal: typed, or completed (the field already shows it). */
  setText: (text: string) => void;
  input: () => HTMLInputElement;
  tables: Tables;
  today: () => string;
  /**
   * The field's own key handling, called after the list's on every keydown; it skips the keys the
   * list took (`event.defaultPrevented`).
   */
  onKeyDown?: (event: KeyboardEvent) => void;
}

export interface CodeSuggest {
  /**
   * Spread onto the field's `<input>`: the combobox role and state, and the handlers that read its
   * text and caret. The field keeps its own name, description, and `aria-invalid`, and sets no
   * `onInput` or `onKeyDown` of its own (see the options).
   */
  field: JSX.InputHTMLAttributes<HTMLInputElement>;
  /** The listbox, rendered in flow right under the field; nothing while it is closed. */
  List: () => JSX.Element;
}

export function createCodeSuggest(options: CodeSuggestOptions): CodeSuggest {
  const listId = createUniqueId();
  const optionId = (index: number): string => `${listId}-o${index}`;
  // The caret while the field has focus and nothing selected, else null.
  const [caret, setCaret] = createSignal<number | null>(null);
  // Escape closed the list; the next text or caret change opens it again.
  const [dismissed, setDismissed] = createSignal(false);
  // The text and caret last read from the field, to tell a change from a repeat.
  let seen: { text: string; caret: number | null } = { text: '', caret: null };

  const completion = createMemo((): CodeCompletion | null => {
    const at = caret();
    const text = options.text();
    // The owner may replace the text (clearing it after an add) before the caret is read again.
    if (at === null || at > text.length || dismissed()) return null;
    return codeCompletion(text, at, options.tables, options.today());
  });
  const ids = createMemo(
    () =>
      completion()
        ?.suggestions.map((s) => s.id)
        .join('\n') ?? '',
  );
  const [active, setActive] = createSignal((): number => {
    // Reading the ids makes every new list start at its first option.
    ids();
    return 0;
  });
  createEffect(
    () => (completion() ? active() : -1),
    (index) => {
      document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
    },
  );

  /** Reads the field's text and caret after an edit, a caret move, or focus. */
  const sync = (field: HTMLInputElement): void => {
    const start = field.selectionStart;
    const at = start !== null && start === field.selectionEnd ? start : null;
    if (field.value !== seen.text || at !== seen.caret) {
      seen = { text: field.value, caret: at };
      setDismissed(false);
    }
    setCaret(at);
  };
  const close = (): void => {
    seen = { text: seen.text, caret: null };
    setCaret(null);
  };

  // A press outside the field blurs it on mousedown. Closing the list right then would move what
  // lies under it (quick add's submit button) before the press ends, and the click would miss, so
  // the list closes once that press is over.
  let pressing = false;
  let closeAfterPress = false;
  onSettled(() => {
    const down = (): void => {
      pressing = true;
    };
    const up = (): void => {
      pressing = false;
      if (!closeAfterPress) return;
      closeAfterPress = false;
      // After this press's click, unless it brought focus back to the field.
      setTimeout(() => {
        if (document.activeElement !== options.input()) close();
      });
    };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('mouseup', up, true);
    return () => {
      document.removeEventListener('mousedown', down, true);
      document.removeEventListener('mouseup', up, true);
    };
  });

  const accept = (suggestion: CodeSuggestion): void => {
    const current = completion();
    if (!current) return;
    const field = options.input();
    const next = acceptSuggestion(options.text(), current, suggestion);
    field.value = next.text;
    options.setText(next.text);
    flush();
    field.focus();
    field.setSelectionRange(next.caret, next.caret);
    sync(field);
  };

  /** The keys the open list takes from the field. */
  const listKey = (event: KeyboardEvent, current: CodeCompletion): void => {
    if (event.key === 'Escape') {
      // Only the list closes: not the dialog around the field, nor the field's own Escape.
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const count = current.suggestions.length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((index) => (index + step + count) % count);
        return;
      }
      case 'Enter':
      case 'Tab': {
        const suggestion = current.suggestions[active()];
        // Enter on the option the code already names adds the task instead.
        if (!suggestion || (event.key === 'Enter' && suggestion.id === current.named)) return;
        event.preventDefault();
        accept(suggestion);
        return;
      }
    }
  };

  const field: JSX.InputHTMLAttributes<HTMLInputElement> = {
    role: 'combobox',
    'aria-autocomplete': 'list',
    get 'aria-expanded'(): 'true' | 'false' {
      return completion() ? 'true' : 'false';
    },
    get 'aria-controls'(): string | undefined {
      return completion() ? listId : undefined;
    },
    get 'aria-activedescendant'(): string | undefined {
      return completion() ? optionId(active()) : undefined;
    },
    onInput: (event) => {
      options.setText(event.currentTarget.value);
      sync(event.currentTarget);
    },
    onKeyDown: (event) => {
      const current = completion();
      if (current && !event.isComposing) listKey(event, current);
      options.onKeyDown?.(event);
    },
    onKeyUp: (event) => sync(event.currentTarget),
    onClick: (event) => sync(event.currentTarget),
    onFocus: (event) => sync(event.currentTarget),
    onBlur: () => {
      if (pressing) closeAfterPress = true;
      else close();
    },
  };

  const List = (): JSX.Element => (
    <Show when={completion()}>
      {(current) => (
        // Pressing anywhere in the list keeps focus, and the soft keyboard, in the field.
        <div class="code-suggest" onMouseDown={(event) => event.preventDefault()}>
          <div
            id={listId}
            role="listbox"
            aria-label={LIST_NAMES[current().sigil]}
            class="code-suggest-list"
          >
            <For each={current().suggestions} keyed={(suggestion) => suggestion.id}>
              {(suggestion, index) => (
                // A button, so a tap picks it; it never takes focus from the field.
                <button
                  type="button"
                  id={optionId(index())}
                  role="option"
                  tabindex={-1}
                  aria-selected={active() === index() ? 'true' : 'false'}
                  class={[
                    'combobox-option',
                    'code-suggest-option',
                    { active: active() === index() },
                  ]}
                  onPointerMove={() => setActive(index())}
                  onClick={() => accept(suggestion())}
                >
                  <Show
                    when={suggestion().dot !== undefined}
                    fallback={<Icon name={suggestion().icon} />}
                  >
                    <span
                      class="dot"
                      style={{ background: suggestion().dot ?? 'transparent' }}
                      aria-hidden="true"
                    />
                  </Show>
                  <span class="combobox-label">{suggestion().label}</span>
                  <Show when={suggestion().detail}>
                    {(detail) => <span class="combobox-detail">{detail()}</span>}
                  </Show>
                </button>
              )}
            </For>
          </div>
        </div>
      )}
    </Show>
  );

  return { field, List };
}
