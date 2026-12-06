// The view editor: name, scope and its target, every filter key, grouping, and sort, checked by the
// view engine's validator before a `views` command goes out. Saved views can also be reordered and
// deleted here (undo brings them back).
import {
  createMemo,
  createSignal,
  createStore,
  createUniqueId,
  For,
  Show,
  useContext,
} from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { GroupBy, Kind, SortKey, Status } from '../contract.ts';
import { comparePosition, isItemInTrash } from '../model/tree.ts';
import { validateViewDef, type ViewDefError } from '../views/index.ts';
import { AppContext } from './app.ts';
import Dialog, { DialogHeader } from './Dialog.tsx';
import { itemTitle, rowName } from './format.ts';
import {
  createViewCommand,
  defFromForm,
  liveViews,
  moveViewCommands,
  patchViewCommand,
  type AssigneeMode,
  type DateMode,
  type ScopeType,
  type ViewForm,
} from './viewform.ts';

const SCOPES: readonly { value: ScopeType; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'area', label: 'One area' },
  { value: 'item', label: 'Inside a project or task' },
  { value: 'person', label: 'Assigned to a person' },
  { value: 'trash', label: 'Trash' },
];
const STATUSES: readonly { value: Status; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'backlog', label: 'Backlog' },
  { value: 'done', label: 'Done' },
];
const KINDS: readonly { value: Kind; label: string }[] = [
  { value: 'project', label: 'Projects' },
  { value: 'task', label: 'Tasks' },
];
const DATE_MODES: readonly { value: DateMode; label: string }[] = [
  { value: 'off', label: 'Any date, or none' },
  { value: 'none', label: 'Without a date' },
  { value: 'any', label: 'With a date' },
  { value: 'range', label: 'In a date range' },
];
const ASSIGNEE_MODES: readonly { value: AssigneeMode; label: string }[] = [
  { value: 'off', label: 'Anyone, or no one' },
  { value: 'none', label: 'Unassigned' },
  { value: 'any', label: 'Assigned to anyone' },
  { value: 'people', label: 'Assigned to…' },
];
const GROUP_BYS: readonly { value: GroupBy; label: string }[] = [
  { value: 'none', label: 'No grouping' },
  { value: 'status', label: 'Status' },
  { value: 'area', label: 'Area' },
  { value: 'date', label: 'Date' },
  { value: 'assignee', label: 'Assignee' },
  { value: 'kind', label: 'Kind' },
];
const SORT_KEYS: readonly { value: SortKey; label: string }[] = [
  { value: 'position', label: 'Outline order' },
  { value: 'date', label: 'Date' },
  { value: 'title', label: 'Title' },
  { value: 'created_at', label: 'Created' },
  { value: 'updated_at', label: 'Updated' },
  { value: 'completed_at', label: 'Completed' },
  { value: 'deleted_at', label: 'Deleted' },
];
const DATE_HELP = 'YYYY-MM-DD, today, today+3, today-1, week_start, or week_end';

function toggle<T>(list: readonly T[], value: T, on: boolean): T[] {
  return on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value);
}

/** A field's error text, wired to its control through aria-describedby. */
function FieldError(props: { id: string; errors: readonly ViewDefError[] }) {
  return (
    <Show when={props.errors.length > 0}>
      <p id={props.id} class="field-error">
        {props.errors.map((e) => e.message).join(' ')}
      </p>
    </Show>
  );
}

export default function ViewEditor(props: { viewId: string | null; form: ViewForm }) {
  const app = useContext(AppContext);
  const [form, setForm] = createStore<ViewForm>(() => structuredClone(props.form));
  const [errors, setErrors] = createSignal<ViewDefError[]>([]);
  const [nameError, setNameError] = createSignal(false);
  const ids = {
    name: createUniqueId(),
    scope: createUniqueId(),
    from: createUniqueId(),
    to: createUniqueId(),
    other: createUniqueId(),
  };
  const errorsAt = (match: (path: string) => boolean): ViewDefError[] =>
    errors().filter((e) => match(e.path));
  const scopeErrors = () => errorsAt((p) => p === 'scope' || p.startsWith('scope.'));
  const fromErrors = () => errorsAt((p) => p === 'filter.date.from');
  const toErrors = () => errorsAt((p) => p === 'filter.date.to');
  const otherErrors = () =>
    errorsAt((p) => !p.startsWith('scope') && p !== 'filter.date.from' && p !== 'filter.date.to');

  const areas = createMemo(() =>
    Object.values(app.tables.areas)
      .filter((a) => a.deleted_at === null)
      .sort(comparePosition),
  );
  const people = createMemo(() =>
    Object.values(app.tables.people)
      .filter((p) => p.deleted_at === null)
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  const items = createMemo(() =>
    Object.values(app.tables.items)
      .filter((i) => !isItemInTrash(app.tables, i))
      .sort((a, b) => itemTitle(a).localeCompare(itemTitle(b))),
  );
  const scopeTargets = (): { id: string; label: string }[] => {
    switch (form.scopeType) {
      case 'area':
        return areas().map((a) => ({ id: a.id, label: rowName(a) }));
      case 'person':
        return people().map((p) => ({ id: p.id, label: rowName(p) }));
      case 'item':
        return items().map((i) => ({
          id: i.id,
          label: `${itemTitle(i)}${i.kind === 'project' ? ' (project)' : ''}`,
        }));
      default:
        return [];
    }
  };
  const existing = () => (props.viewId ? app.tables.views[props.viewId] : undefined);

  const close = (): void => app.closeDialog();

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = (event) => {
    event.preventDefault();
    const name = form.name.trim();
    const result = validateViewDef(defFromForm(form));
    setNameError(name === '');
    setErrors(result.ok ? [] : result.errors);
    if (name === '' || !result.ok) {
      queueMicrotask(() =>
        event.currentTarget.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    const tables = app.engine.current();
    const view = props.viewId ? tables.views[props.viewId] : undefined;
    close();
    if (view) {
      const command = patchViewCommand(view, name, result.def);
      if (command) app.commitCommands(`Updated view “${name}”`, [command]);
      return;
    }
    const id = crypto.randomUUID();
    app.commitCommands(`Created view “${name}”`, [createViewCommand(tables, id, name, result.def)]);
    app.navigate({ type: 'view', id }, true);
  };

  const remove = (): void => {
    const view = existing();
    if (!view) return;
    const name = view.name;
    const next = liveViews(app.engine.current()).find((v) => v.id !== view.id);
    close();
    app.commitCommands(`Deleted view “${name}”`, [{ op: 'delete', table: 'views', id: view.id }]);
    if (next) app.navigate({ type: 'view', id: next.id }, true);
  };

  const move = (to: 'up' | 'down'): void => {
    if (!props.viewId) return;
    const commands = moveViewCommands(app.engine.current(), props.viewId, to);
    if (commands) app.commitCommands(`Moved view “${form.name}” ${to}`, commands);
  };

  return (
    <Dialog
      label={props.viewId ? 'Edit view' : 'New view'}
      class="sheet view-editor"
      onClose={close}
    >
      <DialogHeader title={props.viewId ? 'Edit view' : 'New view'} onClose={close} />
      <form class="dialog-form" novalidate onSubmit={save}>
        <label class="field">
          <span>Name</span>
          <input
            type="text"
            aria-label="Name"
            value={form.name}
            autocomplete="off"
            autofocus
            aria-invalid={nameError() ? 'true' : 'false'}
            aria-describedby={nameError() ? ids.name : undefined}
            onInput={(event) => setForm((f) => void (f.name = event.currentTarget.value))}
          />
        </label>
        <Show when={nameError()}>
          <p id={ids.name} class="field-error">
            Give the view a name.
          </p>
        </Show>

        <fieldset class="fieldset">
          <legend>Shows</legend>
          <div class="field-row">
            <label class="field">
              <span>Scope</span>
              <select
                aria-invalid={scopeErrors().length > 0 ? 'true' : 'false'}
                aria-describedby={scopeErrors().length > 0 ? ids.scope : undefined}
                onChange={(event) =>
                  setForm((f) => {
                    f.scopeType = event.currentTarget.value as ScopeType;
                    f.scopeId = '';
                  })
                }
              >
                <For each={SCOPES}>
                  {(s) => (
                    <option value={s.value} selected={form.scopeType === s.value}>
                      {s.label}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <Show
              when={
                form.scopeType === 'area' ||
                form.scopeType === 'item' ||
                form.scopeType === 'person'
              }
            >
              <label class="field">
                <span>
                  {form.scopeType === 'area'
                    ? 'Area'
                    : form.scopeType === 'person'
                      ? 'Person'
                      : 'Item'}
                </span>
                <select
                  aria-invalid={scopeErrors().length > 0 ? 'true' : 'false'}
                  aria-describedby={scopeErrors().length > 0 ? ids.scope : undefined}
                  onChange={(event) => setForm((f) => void (f.scopeId = event.currentTarget.value))}
                >
                  <option value="" selected={form.scopeId === ''}>
                    Choose…
                  </option>
                  <For each={scopeTargets()}>
                    {(t) => (
                      <option value={t.id} selected={form.scopeId === t.id}>
                        {t.label}
                      </option>
                    )}
                  </For>
                </select>
              </label>
            </Show>
          </div>
          <FieldError id={ids.scope} errors={scopeErrors()} />
        </fieldset>

        <fieldset class="fieldset">
          <legend>Status</legend>
          <div class="checks">
            <For each={STATUSES}>
              {(s) => (
                <label class="check-label">
                  <input
                    type="checkbox"
                    aria-label={s.label}
                    checked={form.status.includes(s.value)}
                    onChange={(event) =>
                      setForm(
                        (f) =>
                          void (f.status = toggle(f.status, s.value, event.currentTarget.checked)),
                      )
                    }
                  />
                  {s.label}
                </label>
              )}
            </For>
          </div>
          <p class="hint">
            None checked shows every status. A done or backlog parent hides its subtasks unless that
            status is checked.
          </p>
        </fieldset>

        <fieldset class="fieldset">
          <legend>Kind</legend>
          <div class="checks">
            <For each={KINDS}>
              {(k) => (
                <label class="check-label">
                  <input
                    type="checkbox"
                    aria-label={k.label}
                    checked={form.kind.includes(k.value)}
                    onChange={(event) =>
                      setForm(
                        (f) => void (f.kind = toggle(f.kind, k.value, event.currentTarget.checked)),
                      )
                    }
                  />
                  {k.label}
                </label>
              )}
            </For>
          </div>
        </fieldset>

        <fieldset class="fieldset">
          <legend>Date</legend>
          <label class="field">
            <span>Dates</span>
            <select
              onChange={(event) =>
                setForm((f) => void (f.dateMode = event.currentTarget.value as DateMode))
              }
            >
              <For each={DATE_MODES}>
                {(m) => (
                  <option value={m.value} selected={form.dateMode === m.value}>
                    {m.label}
                  </option>
                )}
              </For>
            </select>
          </label>
          <Show when={form.dateMode === 'range'}>
            <div class="field-row">
              <label class="field">
                <span>From</span>
                <input
                  type="text"
                  aria-label="From"
                  value={form.dateFrom}
                  placeholder="open"
                  autocomplete="off"
                  aria-invalid={fromErrors().length > 0 ? 'true' : 'false'}
                  aria-describedby={`${ids.from} ${ids.other}-date-help`}
                  onInput={(event) => setForm((f) => void (f.dateFrom = event.currentTarget.value))}
                />
              </label>
              <label class="field">
                <span>To</span>
                <input
                  type="text"
                  aria-label="To"
                  value={form.dateTo}
                  placeholder="open"
                  autocomplete="off"
                  aria-invalid={toErrors().length > 0 ? 'true' : 'false'}
                  aria-describedby={`${ids.to} ${ids.other}-date-help`}
                  onInput={(event) => setForm((f) => void (f.dateTo = event.currentTarget.value))}
                />
              </label>
            </div>
            <p id={`${ids.other}-date-help`} class="hint">
              Each bound is {DATE_HELP}; leave one empty for an open range. Items without a date
              never match a range.
            </p>
            <FieldError id={ids.from} errors={fromErrors()} />
            <FieldError id={ids.to} errors={toErrors()} />
          </Show>
        </fieldset>

        <fieldset class="fieldset">
          <legend>Assignee</legend>
          <label class="field">
            <span>Assignee</span>
            <select
              onChange={(event) =>
                setForm((f) => void (f.assigneeMode = event.currentTarget.value as AssigneeMode))
              }
            >
              <For each={ASSIGNEE_MODES}>
                {(m) => (
                  <option value={m.value} selected={form.assigneeMode === m.value}>
                    {m.label}
                  </option>
                )}
              </For>
            </select>
          </label>
          <Show when={form.assigneeMode === 'people'}>
            <div class="checks">
              <For
                each={people()}
                keyed={(p) => p.id}
                fallback={<p class="hint">No people yet.</p>}
              >
                {(person) => (
                  <label class="check-label">
                    <input
                      type="checkbox"
                      aria-label={rowName(person())}
                      checked={form.assignees.includes(person().id)}
                      onChange={(event) =>
                        setForm(
                          (f) =>
                            void (f.assignees = toggle(
                              f.assignees,
                              person().id,
                              event.currentTarget.checked,
                            )),
                        )
                      }
                    />
                    {rowName(person())}
                  </label>
                )}
              </For>
            </div>
          </Show>
        </fieldset>

        <label class="field">
          <span>Title or note contains</span>
          <input
            type="text"
            aria-label="Title or note contains"
            value={form.text}
            autocomplete="off"
            onInput={(event) => setForm((f) => void (f.text = event.currentTarget.value))}
          />
        </label>

        <div class="field-row">
          <label class="field">
            <span>Group by</span>
            <select
              onChange={(event) =>
                setForm((f) => void (f.groupBy = event.currentTarget.value as GroupBy))
              }
            >
              <For each={GROUP_BYS}>
                {(g) => (
                  <option value={g.value} selected={form.groupBy === g.value}>
                    {g.label}
                  </option>
                )}
              </For>
            </select>
          </label>
          <label class="field">
            <span>Sort by</span>
            <select
              onChange={(event) =>
                setForm((f) => void (f.sortKey = event.currentTarget.value as SortKey))
              }
            >
              <For each={SORT_KEYS}>
                {(k) => (
                  <option value={k.value} selected={form.sortKey === k.value}>
                    {k.label}
                  </option>
                )}
              </For>
            </select>
          </label>
          <label class="check-label">
            <input
              type="checkbox"
              aria-label="Descending"
              checked={form.sortDescending}
              onChange={(event) =>
                setForm((f) => void (f.sortDescending = event.currentTarget.checked))
              }
            />
            Descending
          </label>
        </div>

        <FieldError id={ids.other} errors={otherErrors()} />

        <div class="dialog-actions">
          <Show when={existing()}>
            <div class="dialog-actions-start">
              <button type="button" class="button danger" onClick={remove}>
                Delete view
              </button>
              <button
                type="button"
                class="button"
                disabled={!props.viewId || !moveViewCommands(app.tables, props.viewId, 'up')}
                onClick={() => move('up')}
              >
                Move up
              </button>
              <button
                type="button"
                class="button"
                disabled={!props.viewId || !moveViewCommands(app.tables, props.viewId, 'down')}
                onClick={() => move('down')}
              >
                Move down
              </button>
            </div>
          </Show>
          <button type="button" class="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" class="button primary">
            {props.viewId ? 'Save view' : 'Create view'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
