// One outline row (a tree item) with its displayed children nested below. The row itself takes
// focus (roving tab stop); its controls stay out of the tab order — Tab indents — and keep focus on
// the row when clicked, so every action is also a shortcut on the focused row.
import { createUniqueId, For, Show, useContext } from 'solid-js';
import { checkAction } from '../actions/index.ts';
import { effectiveAreaId, rootOf } from '../model/tree.ts';
import type { OutlineNode } from '../views/index.ts';
import { AppContext } from './app.ts';
import AreaMark from './AreaMark.tsx';
import Avatar from './Avatar.tsx';
import { focusRow, outlineRows, refocusAfter, rowNeighbours } from './dom.ts';
import {
  areaLabel,
  areaLook,
  dayLabel,
  isOverdue,
  itemRef,
  itemTitle,
  longDayLabel,
  rowName,
} from './format.ts';
import Icon from './Icon.tsx';
import InlineText from './InlineText.tsx';
import { OutlineContext } from './outline.ts';

/** Keeps a click on a row control from moving focus off the row. */
function keepRowFocus(event: MouseEvent & { currentTarget: HTMLElement }): void {
  event.preventDefault();
  event.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus();
}

export default function OutlineRow(props: { node: OutlineNode; level: number }) {
  const app = useContext(AppContext);
  const outline = useContext(OutlineContext);
  const item = () => props.node.item;
  const ref = () => itemRef(item());
  const title = (): string => itemTitle(item());
  const done = (): boolean => item().status === 'done';
  const assignee = () => {
    const id = item().assignee_id;
    return id === null ? undefined : app.tables.people[id];
  };
  // A task's area lives on its root: nested rows inherit it and changing it moves the whole tree.
  const area = () => {
    const id = effectiveAreaId(app.tables.items, item());
    return id === null ? undefined : app.tables.areas[id];
  };
  const counts = () => outline.childCounts().get(item().id);
  const metaId = createUniqueId();
  let row!: HTMLLIElement;

  return (
    <li
      ref={(el) => (row = el)}
      role="treeitem"
      aria-level={props.level}
      aria-label={title()}
      aria-describedby={metaId}
      tabindex={outline.tabStop() === item().id ? 0 : -1}
      data-row-id={item().id}
      data-row-type="task"
      class="row-item"
    >
      <div class={['row', { done: done(), backlog: item().status === 'backlog' }]}>
        <input
          type="checkbox"
          class="check"
          tabindex={-1}
          checked={done()}
          aria-label={`Complete “${title()}”`}
          onMouseDown={keepRowFocus}
          onChange={(event) => {
            app.invoke(event.currentTarget.checked ? 'complete' : 'reopen', ref());
            // A refused toggle must not leave the box flipped.
            event.currentTarget.checked = app.engine.current().items[item().id]?.status === 'done';
          }}
        />
        <InlineText
          class="row-title"
          value={item().title}
          label="Title"
          placeholder="Untitled"
          editId={item().id}
          tabindex={-1}
          onCommit={(text) => app.perform('rename', ref(), { text })}
          onEnter={(input) => {
            // On a row just added, Enter starts the next one, so new rows chain; a rename (or an
            // empty title) only saves and returns to the row.
            if (input.value.trim() !== '' && app.addingRow() === item().id) {
              app.addSibling(item());
              return;
            }
            app.setAddingRow(null);
            row.focus();
          }}
          escapeSaves
          onEscape={() => {
            app.setAddingRow(null);
            row.focus();
          }}
          onKeyDown={(event, input, commit) => {
            if (event.key === 'Tab') {
              // As on the row: indent / outdent where that applies, else Tab moves on.
              const action = event.shiftKey ? 'outdent' : 'indent';
              if (!checkAction(app.engine.current(), action, ref()).ok) return;
              event.preventDefault();
              commit();
              app.invoke(action, ref());
              focusRow(item().id, true);
              return;
            }
            if (
              event.key === 'Backspace' &&
              input.value === '' &&
              input.selectionStart === 0 &&
              input.selectionEnd === 0
            ) {
              event.preventDefault();
              // An emptied row goes away; keep editing the row above it.
              const rows = outlineRows();
              const above = rows[rows.indexOf(row) - 1]?.dataset.rowId;
              const neighbours = rowNeighbours(item().id);
              // Removing the row being added keeps the run going from the row above only when that
              // row was added in the same run; an existing row above is a rename, so Enter saves.
              if (app.addingRow() === item().id) app.setAddingRow(above ?? null);
              app.perform('delete', ref(), {});
              if (above) focusRow(above, true);
              else refocusAfter(neighbours);
            }
          }}
        />
        <span class="row-meta" id={metaId}>
          <Show when={item().status === 'backlog'}>
            <span class="chip quiet">Backlog</span>
          </Show>
          <Show
            when={area()}
            fallback={
              <button
                type="button"
                class="icon-button"
                tabindex={-1}
                aria-label="Set area"
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('area.move', itemRef(rootOf(app.tables.items, item())))}
              >
                <Icon name="area" />
              </button>
            }
          >
            {(rowArea) => (
              <button
                type="button"
                class="chip"
                tabindex={-1}
                aria-label={`Area: ${areaLabel(app.tables, rowArea())}`}
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('area.move', itemRef(rootOf(app.tables.items, item())))}
              >
                <AreaMark look={areaLook(rowArea())} />
                {areaLabel(app.tables, rowArea())}
              </button>
            )}
          </Show>
          <Show
            when={item().date}
            fallback={
              <button
                type="button"
                class="icon-button"
                tabindex={-1}
                aria-label="Set date"
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('date.set', ref())}
              >
                <Icon name="calendar" />
              </button>
            }
          >
            {(date) => (
              <button
                type="button"
                class={['chip', 'date-chip', { overdue: isOverdue(item(), app.today()) }]}
                tabindex={-1}
                aria-label={`Date: ${longDayLabel(date())}${isOverdue(item(), app.today()) ? ' (overdue)' : ''}`}
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('date.set', ref())}
              >
                <Icon name="calendar" />
                {dayLabel(date(), app.today())}
              </button>
            )}
          </Show>
          <Show
            when={assignee()}
            fallback={
              <button
                type="button"
                class="icon-button"
                tabindex={-1}
                aria-label="Assign"
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('assignee.set', ref())}
              >
                <Icon name="person" />
              </button>
            }
          >
            {(person) => (
              <button
                type="button"
                class="chip"
                tabindex={-1}
                aria-label={`Assigned to ${rowName(person())}`}
                aria-haspopup="dialog"
                onMouseDown={keepRowFocus}
                onClick={() => app.invoke('assignee.set', ref())}
              >
                <Avatar person={person()} size="medium" />
                {rowName(person())}
              </button>
            )}
          </Show>
          <Show when={item().body.trim() !== ''}>
            <button
              type="button"
              class="icon-button note-mark"
              tabindex={-1}
              aria-label="Note"
              onMouseDown={keepRowFocus}
              onClick={() => app.openDialog({ type: 'note', ref: ref() })}
            >
              <Icon name="notes" />
            </button>
          </Show>
          <Show when={counts()}>
            {(c) => (
              <span class="child-count" aria-label={`${c().done} of ${c().total} subtasks done`}>
                {c().done}/{c().total}
              </span>
            )}
          </Show>
          <Show when={app.status.pendingIds[item().id]}>
            <span
              class="pending-mark"
              role="img"
              aria-label="Waiting to sync"
              title="Waiting to sync"
            />
          </Show>
        </span>
        <button
          type="button"
          class="icon-button row-menu"
          tabindex={-1}
          aria-label={`Actions for “${title()}”`}
          aria-haspopup="menu"
          onMouseDown={keepRowFocus}
          onClick={(event) =>
            app.openDialog({
              type: 'menu',
              ref: ref(),
              anchor: event.currentTarget.getBoundingClientRect(),
            })
          }
        >
          <Icon name="more" />
        </button>
      </div>
      <Show when={props.node.children.length > 0}>
        <ul role="group" class="tree-group">
          <For each={props.node.children} keyed={(node) => node.item.id}>
            {(child) => <OutlineRow node={child()} level={props.level + 1} />}
          </For>
        </ul>
      </Show>
    </li>
  );
}
