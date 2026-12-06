// Every modal surface (palette, pickers, menus, editors, the mobile drawer) is a native modal
// <dialog>: the browser makes the page behind it inert, keeps focus inside, and turns Escape into
// `cancel`. Mounting shows it; the owner unmounts it through `onClose`.
import type { JSX } from '@solidjs/web';
import { onSettled } from 'solid-js';
import Icon from './Icon.tsx';

export interface DialogProps {
  /** Accessible name. */
  label: string;
  onClose: () => void;
  /** Extra classes: `sheet` (bottom sheet on narrow screens), `drawer`, `menu-dialog`, … */
  class?: string;
  /** Inline position for anchored dialogs (row menus). */
  style?: JSX.CSSProperties;
  children: JSX.Element;
}

export default function Dialog(props: DialogProps) {
  let el!: HTMLDialogElement;
  onSettled(() => {
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });
  return (
    <dialog
      ref={(node) => {
        el = node;
        // A click on the dialog box itself (not its content) is a click on the backdrop.
        node.addEventListener('click', (event) => {
          if (event.target === node) props.onClose();
        });
      }}
      class={['dialog', props.class]}
      style={props.style}
      aria-label={props.label}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <div class="dialog-body">{props.children}</div>
    </dialog>
  );
}

/** A dialog's title row with its close button. */
export function DialogHeader(props: { title: string; onClose: () => void; id?: string }) {
  return (
    <header class="dialog-header">
      <h2 id={props.id}>{props.title}</h2>
      <button type="button" class="icon-button" aria-label="Close" onClick={() => props.onClose()}>
        <Icon name="close" />
      </button>
    </header>
  );
}
