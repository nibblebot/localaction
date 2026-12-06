// Markdown notes on areas and items: a rendered view (markdown-it, raw HTML off) and a plain
// textarea editor. Leaving the editor saves; Cancel throws the draft away.
import { createSignal, flush, onSettled, Show, useContext } from 'solid-js';
import type { EntityRef } from '../actions/index.ts';
import { AppContext } from './app.ts';
import { renderMarkdown } from './markdown.ts';

/** The rendered note; nothing when the body is empty. */
export function NoteView(props: { body: string }) {
  return (
    <Show when={props.body.trim() !== ''}>
      <div class="markdown" innerHTML={renderMarkdown(props.body)} />
    </Show>
  );
}

export interface NoteEditorProps {
  body: string;
  /** Called with the draft when the editor is left (Save, Escape, Ctrl/Cmd+Enter, blur outside). */
  onSave: (body: string) => void;
  onCancel: () => void;
}

/** The note editor: a labelled textarea with Save and Cancel. */
export function NoteEditor(props: NoteEditorProps) {
  const app = useContext(AppContext);
  let area!: HTMLTextAreaElement;
  let done = false;
  const finish = (save: boolean): void => {
    if (done) return;
    done = true;
    if (save) props.onSave(area.value);
    else props.onCancel();
  };
  onSettled(() => {
    area.value = props.body;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  });
  return (
    <div
      class="note-editor"
      onFocusOut={(event) => {
        // Focus leaving the editor altogether (not to its own buttons) saves the draft.
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        if (next === null) return;
        finish(true);
      }}
    >
      <label class="field">
        <span>Note (Markdown)</span>
        <textarea
          ref={(el) => (area = el)}
          rows={8}
          aria-label="Note (Markdown)"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (app.mac ? event.metaKey : event.ctrlKey)) {
              event.preventDefault();
              finish(true);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              finish(true);
            }
          }}
        />
      </label>
      <div class="dialog-actions">
        <button type="button" class="button" onClick={() => finish(false)}>
          Cancel
        </button>
        <button type="button" class="button primary" onClick={() => finish(true)}>
          Save note
        </button>
      </div>
    </div>
  );
}

/** A note section for the view header: rendered, with an editor in place. */
export function NoteSection(props: { target: EntityRef; body: string }) {
  const app = useContext(AppContext);
  const [editing, setEditing] = createSignal(false);
  let toggle: HTMLButtonElement | undefined;
  const close = (): void => {
    setEditing(false);
    flush();
    toggle?.focus();
  };
  return (
    <section class="note-section" aria-label="Note">
      <Show
        when={editing()}
        fallback={
          <>
            <NoteView body={props.body} />
            <button
              ref={(el) => (toggle = el)}
              type="button"
              class="button small quiet"
              onClick={() => setEditing(true)}
            >
              {props.body.trim() === '' ? 'Add a note' : 'Edit note'}
            </button>
          </>
        }
      >
        <NoteEditor
          body={props.body}
          onSave={(body) => {
            app.perform('note.edit', props.target, { body });
            close();
          }}
          onCancel={close}
        />
      </Show>
    </section>
  );
}
