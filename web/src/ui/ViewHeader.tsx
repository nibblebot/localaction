// The focused view's header: a saved view's name, the opened area, task, or person with
// inline rename, colour, status, date, assignee, and note (plus "Save as view" for focus views), or
// a query's title. Every header ends with the query bar: the view's query as text, Area and Person
// selects, and on a draft Save, Save as view…, and Reset.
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
import { checkAction, type EntityRef } from '../actions/index.ts';
import { COLORS, type Area, type Item, type Person, type View } from '../contract.ts';
import { ancestors, areaPath, isItemInTrash } from '../model/tree.ts';
import {
  areaChoice,
  doneChoice,
  formatQuery,
  parseQuery,
  personChoice,
  withArea,
  withDone,
  withPerson,
  type AreaChoice,
  type PersonChoice,
  type ViewDef,
} from '../views/index.ts';
import { AppContext, baseName, queryTitle } from './app.ts';
import AreaMark from './AreaMark.tsx';
import Avatar from './Avatar.tsx';
import {
  areaLabel,
  areaLook,
  dayLabel,
  isOverdue,
  itemTitle,
  liveAreas,
  longDayLabel,
  rowName,
} from './format.ts';
import Icon from './Icon.tsx';
import InlineText from './InlineText.tsx';
import type { BaseRoute } from './router.ts';
import { formFromDef } from './viewform.ts';
import { NoteSection } from './Note.tsx';

function MenuButton(props: { target: EntityRef; name: string }) {
  const app = useContext(AppContext);
  return (
    <button
      type="button"
      class="icon-button"
      aria-label={`Actions for “${props.name}”`}
      aria-haspopup="menu"
      onClick={(event) =>
        app.openDialog({
          type: 'menu',
          ref: props.target,
          anchor: event.currentTarget.getBoundingClientRect(),
        })
      }
    >
      <Icon name="more" />
    </button>
  );
}

function SaveAsView(props: { name: string; def: ViewDef }) {
  const app = useContext(AppContext);
  return (
    <button
      type="button"
      class="button small quiet"
      aria-haspopup="dialog"
      onClick={() =>
        app.openDialog({
          type: 'view-editor',
          viewId: null,
          form: formFromDef(props.name, props.def),
        })
      }
    >
      Save as view
    </button>
  );
}

/** Says a row is in Trash, with Restore when the row itself was deleted. */
function TrashNotice(props: { target: EntityRef; what: string }) {
  const app = useContext(AppContext);
  const restorable = () => checkAction(app.tables, 'restore', props.target).ok;
  return (
    <p class="notice" role="note">
      <Icon name="trash" />
      <span>
        This {props.what} is in Trash
        {restorable() ? '.' : ' with the area or item it belongs to.'}
      </span>
      <Show when={restorable()}>
        <button
          type="button"
          class="button small"
          onClick={() => app.invoke('restore', props.target)}
        >
          Restore
        </button>
      </Show>
    </p>
  );
}

/** A select option. */
interface Choice {
  value: string;
  label: string;
}

/**
 * The live rows of a select (`<prefix>:<id>`), plus the chosen one when it is in Trash or not on
 * the device, so the select always shows the definition's choice.
 */
function withChosen(
  live: Choice[],
  chosen: string | null,
  prefix: 'area' | 'person',
  name: (id: string) => string | undefined,
): Choice[] {
  if (!chosen?.startsWith(`${prefix}:`) || live.some((c) => c.value === chosen)) return live;
  const found = name(chosen.slice(prefix.length + 1));
  const label = found === undefined ? `Unknown ${prefix}` : `${found} (in Trash)`;
  return [...live, { value: chosen, label }];
}

/**
 * One row: the Area and Person selects combine an area with a person without a saved view, Show
 * done adds or removes done items, then the view's query as text (the code grammar of docs/ux.md
 * "Queries"): Enter applies it, Escape puts the view's query back. A draft (query route) ends the
 * row with Save (into its saved view), Save as view…, and Reset.
 */
function QueryBar(props: { def: ViewDef }) {
  const app = useContext(AppContext);
  const errorId = createUniqueId();
  let input!: HTMLInputElement;
  /** The user typed since the field last showed the view's query. */
  let edited = false;
  const text = createMemo(() => formatQuery(props.def, app.tables));
  // The field follows the view unless the user is typing in it.
  createEffect(text, (value) => {
    if (edited && document.activeElement === input) return;
    input.value = value;
    edited = false;
  });
  /** The first error of the last Enter, for the query the view had then. */
  const [error, setError] = createSignal<{ message: string; text: string } | null>(null);
  const shownError = (): string | null => {
    const e = error();
    return e && e.text === text() ? e.message : null;
  };

  const area = createMemo(() => areaChoice(props.def));
  const person = createMemo(() => personChoice(props.def));
  const done = createMemo(() => doneChoice(props.def));
  const areas = createMemo(() =>
    withChosen(
      liveAreas(app.tables).map((a) => ({
        value: `area:${a.id}`,
        label: areaLabel(app.tables, a),
      })),
      area(),
      'area',
      (id) => {
        const found = app.tables.areas[id];
        return found && areaLabel(app.tables, found);
      },
    ),
  );
  const people = createMemo(() =>
    withChosen(
      Object.values(app.tables.people)
        .filter((p) => p.deleted_at === null)
        .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
        .map((p) => ({ value: `person:${p.id}`, label: rowName(p) })),
      person(),
      'person',
      (id) => {
        const found = app.tables.people[id];
        return found && rowName(found);
      },
    ),
  );
  /** The focused draft, on a query route. */
  const draft = createMemo(() => {
    const f = app.focus();
    return f.kind === 'query' ? f : null;
  });
  /** The draft edits a saved view that is still there. */
  const savable = createMemo(() => {
    const base = draft()?.base;
    return base?.type === 'view' && baseName(app.tables, base) !== null;
  });

  return (
    <form
      class="query-bar"
      role="search"
      aria-label="View query"
      onSubmit={(event) => {
        event.preventDefault();
        // Enter on the unchanged query keeps the view as it is, even one its text cannot express
        // exactly (the view editor's empty people list, a person scope with other assignees).
        if (input.value.trim() === text()) {
          setError(null);
          return;
        }
        const parsed = parseQuery(input.value, app.tables);
        if (!parsed.ok) {
          const first = parsed.errors[0];
          if (!first) return;
          setError({ message: first.message, text: text() });
          input.setSelectionRange(first.start, first.end);
          return;
        }
        setError(null);
        input.value = formatQuery(parsed.def, app.tables);
        edited = false;
        app.applyDef(parsed.def);
      }}
    >
      <div class="query-row">
        <Show when={area()}>
          {(choice) => (
            <select
              id="view-query-area"
              class="query-select"
              aria-label="Area"
              onChange={(event) => {
                setError(null);
                const value = event.currentTarget.value as AreaChoice;
                app.applyDef(withArea(props.def, value));
              }}
            >
              <option value="any" selected={choice() === 'any'}>
                Any area
              </option>
              <option value="inbox" selected={choice() === 'inbox'}>
                Inbox
              </option>
              <For each={areas()} keyed={(c) => c.value}>
                {(c) => (
                  <option value={c().value} selected={choice() === c().value}>
                    {c().label}
                  </option>
                )}
              </For>
            </select>
          )}
        </Show>
        <Show when={person()}>
          {(choice) => (
            <select
              id="view-query-person"
              class="query-select"
              aria-label="Person"
              onChange={(event) => {
                setError(null);
                const value = event.currentTarget.value as Exclude<PersonChoice, 'several'>;
                app.applyDef(withPerson(props.def, value));
              }}
            >
              <option value="any" selected={choice() === 'any'}>
                Anyone
              </option>
              <option value="none" selected={choice() === 'none'}>
                Unassigned
              </option>
              <option value="assigned" selected={choice() === 'assigned'}>
                Assigned
              </option>
              <Show when={choice() === 'several'}>
                <option value="several" disabled selected>
                  Several people
                </option>
              </Show>
              <For each={people()} keyed={(c) => c.value}>
                {(c) => (
                  <option value={c().value} selected={choice() === c().value}>
                    {c().label}
                  </option>
                )}
              </For>
            </select>
          )}
        </Show>
        <Show when={done()}>
          {(choice) => (
            <button
              id="view-query-done"
              type="button"
              class="query-toggle"
              aria-pressed={choice() === 'shown' ? 'true' : 'false'}
              onClick={() => {
                setError(null);
                app.applyDef(withDone(props.def, choice() !== 'shown'));
              }}
            >
              Show done
            </button>
          )}
        </Show>
        <input
          ref={(el) => (input = el)}
          id="view-query"
          class="query-input"
          type="text"
          aria-label="Query"
          aria-invalid={shownError() ? 'true' : undefined}
          aria-describedby={shownError() ? errorId : undefined}
          placeholder="+area @person !date words"
          enterkeyhint="search"
          autocomplete="off"
          spellcheck={false}
          onInput={() => {
            edited = true;
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            input.value = text();
            edited = false;
            setError(null);
            input.blur();
          }}
        />
        <Show when={draft()}>
          {(d) => (
            <>
              <Show when={savable()}>
                <button type="button" class="button small primary" onClick={() => app.saveDraft()}>
                  Save
                </button>
              </Show>
              <button
                type="button"
                class="button small"
                aria-haspopup="dialog"
                onClick={() =>
                  app.openDialog({
                    type: 'view-editor',
                    viewId: null,
                    form: formFromDef(queryTitle(app.tables, d().base), props.def),
                  })
                }
              >
                Save as view…
              </button>
              <Show when={d().base !== null}>
                <button type="button" class="button small quiet" onClick={() => app.resetDraft()}>
                  Reset
                </button>
              </Show>
            </>
          )}
        </Show>
      </div>
      <p id={errorId} class="query-error" aria-live="polite">
        {shownError()}
      </p>
    </form>
  );
}

function SavedViewHeader(props: { view: View }) {
  const app = useContext(AppContext);
  return (
    <header class="pane-header">
      <div class="title-row">
        <h1 id="pane-title" class="pane-title" tabindex="-1">
          {props.view.name.trim() === '' ? 'Untitled view' : props.view.name}
        </h1>
        <button
          type="button"
          class="button small quiet"
          aria-haspopup="dialog"
          onClick={() =>
            app.openDialog({
              type: 'view-editor',
              viewId: props.view.id,
              form: formFromDef(props.view.name, props.view),
            })
          }
        >
          <Icon name="settings" />
          Edit view
        </button>
      </div>
      <QueryBar def={props.view} />
    </header>
  );
}

function AreaHeader(props: { area: Area; def: ViewDef }) {
  const app = useContext(AppContext);
  const ref = (): EntityRef => ({ type: 'area', id: props.area.id });
  const colorLabel = () => COLORS.find((c) => c.id === props.area.color)?.label ?? 'none';
  /** The parent area of a sub-area, linked above its name. */
  const parent = () => areaPath(app.tables.areas, props.area).at(-2);
  return (
    <header class="pane-header">
      <Show when={parent()} fallback={<p class="eyebrow">Area</p>}>
        {(p) => (
          <nav class="crumbs" aria-label="Breadcrumb">
            <ol>
              <li>
                <a href={`#/a/${p().id}`}>{rowName(p())}</a>
              </li>
            </ol>
          </nav>
        )}
      </Show>
      <div class="title-row">
        <button
          type="button"
          class="icon-button color-button"
          aria-label={`Colour: ${colorLabel()}`}
          aria-haspopup="dialog"
          onClick={() => app.invoke('color.set', ref())}
        >
          <AreaMark look={areaLook(props.area)} large />
        </button>
        <h1 id="pane-title" class="pane-title" tabindex="-1">
          <InlineText
            class="title-input"
            value={props.area.name}
            label="Area name"
            placeholder="Untitled area"
            editId={props.area.id}
            onCommit={(text) => app.perform('rename', ref(), { text })}
          />
        </h1>
        <SaveAsView name={rowName(props.area)} def={props.def} />
        <MenuButton target={ref()} name={rowName(props.area)} />
      </div>
      <Show when={props.area.deleted_at !== null}>
        <TrashNotice target={ref()} what="area" />
      </Show>
      <NoteSection target={ref()} body={props.area.body} />
      <QueryBar def={props.def} />
    </header>
  );
}

function ItemHeader(props: { item: Item; def: ViewDef }) {
  const app = useContext(AppContext);
  const ref = (): EntityRef => ({ type: 'task', id: props.item.id });
  const crumbs = createMemo(() => ancestors(app.tables.items, props.item).reverse());
  const area = () => {
    const root = crumbs()[0] ?? props.item;
    return root.area_id === null ? null : app.tables.areas[root.area_id];
  };
  const assignee = () =>
    props.item.assignee_id === null ? undefined : app.tables.people[props.item.assignee_id];
  const inTrash = () => isItemInTrash(app.tables, props.item);
  return (
    <header class="pane-header">
      <nav class="crumbs" aria-label="Breadcrumb">
        <ol>
          <li>
            <Show when={area()} fallback={<a href="#/v/inbox">Inbox</a>}>
              {(a) => <a href={`#/a/${a().id}`}>{rowName(a())}</a>}
            </Show>
          </li>
          <For each={crumbs()} keyed={(c) => c.id}>
            {(crumb) => (
              <li>
                <a href={`#/i/${crumb().id}`}>{itemTitle(crumb())}</a>
              </li>
            )}
          </For>
        </ol>
      </nav>
      <div class="title-row">
        <input
          type="checkbox"
          class="check"
          checked={props.item.status === 'done'}
          aria-label={`Complete “${itemTitle(props.item)}”`}
          onChange={(event) => {
            app.invoke(event.currentTarget.checked ? 'complete' : 'reopen', ref());
            event.currentTarget.checked =
              app.engine.current().items[props.item.id]?.status === 'done';
          }}
        />
        <h1 id="pane-title" class="pane-title" tabindex="-1">
          <InlineText
            class="title-input"
            value={props.item.title}
            label="Task title"
            placeholder="Untitled"
            editId={props.item.id}
            onCommit={(text) => app.perform('rename', ref(), { text })}
          />
        </h1>
        <SaveAsView name={itemTitle(props.item)} def={props.def} />
        <MenuButton target={ref()} name={itemTitle(props.item)} />
      </div>
      <div class="header-meta">
        <button
          type="button"
          class={['chip', 'toggle', { active: props.item.status === 'backlog' }]}
          aria-pressed={props.item.status === 'backlog' ? 'true' : 'false'}
          disabled={props.item.status === 'done'}
          onClick={() =>
            app.invoke(props.item.status === 'backlog' ? 'backlog.restore' : 'backlog.send', ref())
          }
        >
          Backlog
        </button>
        <span class="chip-pair">
          <button
            type="button"
            class={['chip', { overdue: isOverdue(props.item, app.today()) }]}
            aria-haspopup="dialog"
            aria-label={
              props.item.date ? `Date: ${longDayLabel(props.item.date)}. Change date` : 'Set date'
            }
            onClick={() => app.invoke('date.set', ref())}
          >
            <Icon name="calendar" />
            {props.item.date ? dayLabel(props.item.date, app.today()) : 'Set date'}
          </button>
          <Show when={props.item.date}>
            <button
              type="button"
              class="icon-button"
              aria-label="Clear date"
              onClick={() => app.invoke('date.clear', ref())}
            >
              <Icon name="close" />
            </button>
          </Show>
        </span>
        <span class="chip-pair">
          <button
            type="button"
            class="chip"
            aria-haspopup="dialog"
            aria-label={assignee() ? `Assigned to ${rowName(assignee()!)}. Change` : 'Assign'}
            onClick={() => app.invoke('assignee.set', ref())}
          >
            <Show when={assignee()} fallback={<Icon name="person" />}>
              {(person) => <Avatar person={person()} />}
            </Show>
            {assignee() ? rowName(assignee()!) : 'Assign'}
          </button>
          <Show when={assignee()}>
            <button
              type="button"
              class="icon-button"
              aria-label="Unassign"
              onClick={() => app.invoke('assignee.clear', ref())}
            >
              <Icon name="close" />
            </button>
          </Show>
        </span>
      </div>
      <Show when={inTrash()}>
        <TrashNotice target={ref()} what="task" />
      </Show>
      <NoteSection target={ref()} body={props.item.body} />
      <QueryBar def={props.def} />
    </header>
  );
}

function PersonHeader(props: { person: Person; def: ViewDef }) {
  const app = useContext(AppContext);
  const ref = (): EntityRef => ({ type: 'person', id: props.person.id });
  return (
    <header class="pane-header">
      <p class="eyebrow">Person · open and backlog items</p>
      <div class="title-row">
        <button
          type="button"
          class="avatar-button"
          aria-haspopup="dialog"
          aria-label={`${props.person.avatar === null ? 'Add a photo of' : 'Change the photo of'} ${rowName(props.person)}`}
          onClick={() => app.invoke('avatar.set', ref())}
        >
          <Avatar person={props.person} size="large" />
        </button>
        <h1 id="pane-title" class="pane-title" tabindex="-1">
          <InlineText
            class="title-input"
            value={props.person.name}
            label="Person name"
            placeholder="Unnamed"
            editId={props.person.id}
            onCommit={(text) => app.perform('rename', ref(), { text })}
          />
        </h1>
        <SaveAsView name={rowName(props.person)} def={props.def} />
        <MenuButton target={ref()} name={rowName(props.person)} />
      </div>
      <Show when={props.person.deleted_at !== null}>
        <TrashNotice target={ref()} what="person" />
      </Show>
      <QueryBar def={props.def} />
    </header>
  );
}

/** A query route: the name of the view it edits ("Edited view"), else "Query". */
function QueryHeader(props: { def: ViewDef; base: BaseRoute | null }) {
  const app = useContext(AppContext);
  return (
    <header class="pane-header">
      <p class="eyebrow">{props.base ? 'Edited view' : 'Query'}</p>
      <div class="title-row">
        <h1 id="pane-title" class="pane-title" tabindex="-1">
          {queryTitle(app.tables, props.base)}
        </h1>
      </div>
      <QueryBar def={props.def} />
    </header>
  );
}

export default function ViewHeader() {
  const app = useContext(AppContext);
  const of = <K extends 'view' | 'area' | 'item' | 'person' | 'query'>(kind: K) => {
    const f = app.focus();
    return f.kind === kind ? (f as Extract<typeof f, { kind: K }>) : null;
  };
  return (
    <Switch>
      <Match when={of('view')}>{(f) => <SavedViewHeader view={f().view} />}</Match>
      <Match when={of('area')}>{(f) => <AreaHeader area={f().area} def={f().def} />}</Match>
      <Match when={of('item')}>{(f) => <ItemHeader item={f().item} def={f().def} />}</Match>
      <Match when={of('person')}>{(f) => <PersonHeader person={f().person} def={f().def} />}</Match>
      <Match when={of('query')}>{(f) => <QueryHeader def={f().def} base={f().base} />}</Match>
    </Switch>
  );
}
