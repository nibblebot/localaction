// Small dialogs: a row's note, quick add to Inbox, and new area / new person.
import { createMemo, createSignal, createUniqueId, For, Show, untrack, useContext } from 'solid-js';
import type { EntityRef } from '../actions/index.ts';
import { AppContext } from './app.ts';
import CodePreview, { codePreview } from './CodePreview.tsx';
import { createCodeSuggest } from './CodeSuggest.tsx';
import Dialog, { DialogHeader } from './Dialog.tsx';
import { liveAreas, refName, rowName } from './format.ts';
import { NoteView } from './Note.tsx';

/** A row's note: write or preview; leaving the dialog saves, "Discard changes" does not. */
export function NoteDialog(props: { target: EntityRef }) {
  const app = useContext(AppContext);
  const name = () => refName(app.tables, props.target) ?? 'Untitled';
  const body = (): string => {
    const t = props.target;
    const row = t.type === 'area' ? app.tables.areas[t.id] : app.tables.items[t.id];
    return row?.body ?? '';
  };
  const [draft, setDraft] = createSignal(() => body());
  const [preview, setPreview] = createSignal(false);
  const leave = (): void => {
    if (draft() !== body()) app.finish('note.edit', props.target, { body: draft() });
    else app.closeDialog();
  };
  return (
    <Dialog label={`Note on “${name()}”`} class="sheet note-dialog" onClose={leave}>
      <DialogHeader title={`Note on “${name()}”`} onClose={leave} />
      <div class="segmented" role="group" aria-label="Note mode">
        <button
          type="button"
          aria-pressed={preview() ? 'false' : 'true'}
          onClick={() => setPreview(false)}
        >
          Write
        </button>
        <button
          type="button"
          aria-pressed={preview() ? 'true' : 'false'}
          onClick={() => setPreview(true)}
        >
          Preview
        </button>
      </div>
      <Show
        when={!preview()}
        fallback={
          <div class="note-preview">
            <Show when={draft().trim() !== ''} fallback={<p class="muted">Nothing to preview.</p>}>
              <NoteView body={draft()} />
            </Show>
          </div>
        }
      >
        <label class="field">
          <span>Note (Markdown)</span>
          <textarea
            rows={10}
            aria-label="Note (Markdown)"
            value={draft()}
            autofocus
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (app.mac ? event.metaKey : event.ctrlKey)) {
                event.preventDefault();
                leave();
              }
            }}
          />
        </label>
      </Show>
      <div class="dialog-actions">
        <button type="button" class="button" onClick={() => app.closeDialog()}>
          Discard changes
        </button>
        <button type="button" class="button primary" onClick={leave}>
          Save note
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Quick add (contract §10): one task into Inbox, or into the area a `+area` code names, with the
 * code being typed suggested and the typed codes previewed under the field. A text with bad codes
 * stays, with its error, to fix.
 */
export function QuickAdd() {
  const app = useContext(AppContext);
  const [title, setTitle] = createSignal('');
  const preview = createMemo(() => codePreview(title(), app.tables, app.today()));
  const previewId = createUniqueId();
  let input!: HTMLInputElement;
  const suggest = createCodeSuggest({
    text: title,
    setText: setTitle,
    input: () => input,
    tables: app.tables,
    today: app.today,
  });
  return (
    <Dialog label="Quick add to Inbox" class="sheet small" onClose={() => app.closeDialog()}>
      <DialogHeader title="Quick add to Inbox" onClose={() => app.closeDialog()} />
      <form
        class="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          const text = title().trim();
          if (text === '') return;
          if (app.addToInbox(text) === null) {
            input.focus();
            return;
          }
          app.closeDialog();
        }}
      >
        <label class="field">
          <span>Task</span>
          <input
            ref={(el) => (input = el)}
            {...suggest.field}
            type="text"
            aria-label="Task"
            aria-invalid={preview()?.error ? 'true' : 'false'}
            aria-describedby={preview() ? previewId : undefined}
            placeholder="Title +area @person !date"
            value={title()}
            autocomplete="off"
            enterkeyhint="done"
            required
            autofocus
          />
        </label>
        <suggest.List />
        <CodePreview id={previewId} content={preview()} />
        <div class="dialog-actions">
          <button type="submit" class="button primary">
            Add to {preview()?.chips.find((chip) => chip.kind === 'Area')?.label ?? 'Inbox'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * New area or new person: a name, then the new row opens. A new area can go inside a top-level
 * area (making it a sub-area); the Inside field starts on `parentId`, else on Top level.
 */
export function CreateDialog(props: { kind: 'area' | 'person'; parentId?: string }) {
  const app = useContext(AppContext);
  const [name, setName] = createSignal('');
  const parents = createMemo(() => liveAreas(app.tables).filter((a) => a.parent_id === null));
  const [inside, setInside] = createSignal(
    untrack(() => (parents().some((a) => a.id === props.parentId) ? (props.parentId ?? '') : '')),
  );
  const title = (): string => (props.kind === 'area' ? 'New area' : 'New person');
  return (
    <Dialog label={title()} class="sheet small" onClose={() => app.closeDialog()}>
      <DialogHeader title={title()} onClose={() => app.closeDialog()} />
      <form
        class="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          const text = name().trim();
          if (text === '') return;
          const kind = props.kind;
          app.closeDialog();
          const plan =
            kind === 'area'
              ? app.perform('area.create', inside() === '' ? {} : { parent_id: inside() }, {
                  name: text,
                })
              : app.perform('person.create', null, { name: text });
          const id = plan?.commands[0]?.id;
          if (id)
            app.navigate(kind === 'area' ? { type: 'area', id } : { type: 'person', id }, true);
        }}
      >
        <label class="field">
          <span>Name</span>
          <input
            type="text"
            aria-label="Name"
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
            autocomplete="off"
            required
            autofocus
          />
        </label>
        <Show when={props.kind === 'area' && parents().length > 0}>
          <label class="field">
            <span>Inside</span>
            <select aria-label="Inside" onChange={(event) => setInside(event.currentTarget.value)}>
              <option value="" selected={inside() === ''}>
                Top level
              </option>
              <For each={parents()} keyed={(a) => a.id}>
                {(a) => (
                  <option value={a().id} selected={inside() === a().id}>
                    {rowName(a())}
                  </option>
                )}
              </For>
            </select>
          </label>
        </Show>
        <div class="dialog-actions">
          <button type="submit" class="button primary">
            {props.kind === 'area' ? 'Add area' : 'Add person'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
