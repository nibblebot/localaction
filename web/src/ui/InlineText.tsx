// A text field that looks like text until focused: titles and names edit in place. The field is
// uncontrolled while focused, so a synced change never overwrites what is being typed; it commits
// on Enter and on blur, and Escape puts the stored value back (or, with `escapeSaves`, commits).
import { createEffect, flush } from 'solid-js';

export interface InlineTextProps {
  value: string;
  /** Accessible name of the field. */
  label: string;
  placeholder?: string;
  /** `data-edit-id`: lets rename actions find and focus this field. */
  editId?: string;
  class?: string;
  /** -1 inside outline rows, which take focus themselves (roving focus). */
  tabindex?: number;
  onCommit: (text: string) => void;
  /** After Enter committed. Default: leave the field. */
  onEnter?: (input: HTMLInputElement) => void;
  /** Escape commits instead of restoring the stored value (outline rows, like an outliner). */
  escapeSaves?: boolean;
  /** After Escape restored (or committed) the value. Default: leave the field. */
  onEscape?: (input: HTMLInputElement) => void;
  /** Other keys; call `commit()` first when the key acts on the row. */
  onKeyDown?: (event: KeyboardEvent, input: HTMLInputElement, commit: () => void) => void;
}

export default function InlineText(props: InlineTextProps) {
  let input!: HTMLInputElement;
  createEffect(
    () => props.value,
    (value) => {
      if (document.activeElement !== input) input.value = value;
    },
  );
  const commit = (): void => {
    if (input.value === props.value) return;
    props.onCommit(input.value);
    flush();
    // Show what was stored: the new text, or the old one when the edit was refused.
    input.value = props.value;
  };
  return (
    <input
      ref={(el) => (input = el)}
      type="text"
      class={['inline-text', props.class]}
      aria-label={props.label}
      placeholder={props.placeholder}
      data-edit-id={props.editId}
      tabindex={props.tabindex}
      autocomplete="off"
      spellcheck={false}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          commit();
          if (props.onEnter) props.onEnter(input);
          else input.blur();
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (props.escapeSaves) commit();
          else input.value = props.value;
          if (props.onEscape) props.onEscape(input);
          else input.blur();
          return;
        }
        props.onKeyDown?.(event, input, commit);
      }}
    />
  );
}
