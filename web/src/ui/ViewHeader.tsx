// The focused view's header: a saved view's name, or the opened area, project, task, or person with
// inline rename, colour, status, date, assignee, and note — plus "Save as view" for focus views.
import { createMemo, For, Match, Show, Switch, useContext } from 'solid-js';
import { checkAction, type EntityRef } from '../actions/index.ts';
import { COLORS, type Area, type Item, type Person, type View } from '../contract.ts';
import { ancestors, isItemInTrash } from '../model/tree.ts';
import type { ViewDef } from '../views/index.ts';
import { AppContext } from './app.ts';
import { colorHex, dayLabel, isOverdue, itemTitle, longDayLabel, rowName } from './format.ts';
import Icon from './Icon.tsx';
import InlineText from './InlineText.tsx';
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
    </header>
  );
}

function AreaHeader(props: { area: Area; def: ViewDef }) {
  const app = useContext(AppContext);
  const ref = (): EntityRef => ({ type: 'area', id: props.area.id });
  const colorLabel = () => COLORS.find((c) => c.id === props.area.color)?.label ?? 'none';
  return (
    <header class="pane-header">
      <p class="eyebrow">Area</p>
      <div class="title-row">
        <button
          type="button"
          class="icon-button color-button"
          aria-label={`Colour: ${colorLabel()}`}
          aria-haspopup="dialog"
          onClick={() => app.invoke('color.set', ref())}
        >
          <span
            class={['dot', 'large', { empty: props.area.color === null }]}
            style={{ background: colorHex(props.area.color) ?? 'transparent' }}
          />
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
    </header>
  );
}

function ItemHeader(props: { item: Item; def: ViewDef }) {
  const app = useContext(AppContext);
  const ref = (): EntityRef => ({ type: props.item.kind, id: props.item.id });
  const kindLabel = () => (props.item.kind === 'project' ? 'Project' : 'Task');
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
            label={`${kindLabel()} title`}
            placeholder="Untitled"
            editId={props.item.id}
            onCommit={(text) => app.perform('rename', ref(), { text })}
          />
        </h1>
        <SaveAsView name={itemTitle(props.item)} def={props.def} />
        <MenuButton target={ref()} name={itemTitle(props.item)} />
      </div>
      <div class="header-meta">
        <span class="chip quiet">
          <Icon name={props.item.kind === 'project' ? 'project' : 'check'} />
          {kindLabel()}
        </span>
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
            <Icon name="person" />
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
        <TrashNotice target={ref()} what={kindLabel().toLowerCase()} />
      </Show>
      <NoteSection target={ref()} body={props.item.body} />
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
        <Icon name="person" class="title-icon" />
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
    </header>
  );
}

export default function ViewHeader() {
  const app = useContext(AppContext);
  const of = <K extends 'view' | 'area' | 'item' | 'person'>(kind: K) => {
    const f = app.focus();
    return f.kind === kind ? (f as Extract<typeof f, { kind: K }>) : null;
  };
  return (
    <Switch>
      <Match when={of('view')}>{(f) => <SavedViewHeader view={f().view} />}</Match>
      <Match when={of('area')}>{(f) => <AreaHeader area={f().area} def={f().def} />}</Match>
      <Match when={of('item')}>{(f) => <ItemHeader item={f().item} def={f().def} />}</Match>
      <Match when={of('person')}>{(f) => <PersonHeader person={f().person} def={f().def} />}</Match>
    </Switch>
  );
}
