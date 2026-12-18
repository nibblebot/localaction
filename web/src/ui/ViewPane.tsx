// The one outline renderer (contract §9): the focused view's header, its groups with live counts,
// rows nested to any depth, and the inline add. Trash renders its flat rows with Restore.
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  useContext,
} from 'solid-js';
import {
  evaluateView,
  type EntityRow,
  type OutlineNode,
  type ViewDef,
  type ViewGroup,
} from '../views/index.ts';
import { AppContext, queryTitle, refOfRow } from './app.ts';
import CodePreview, { codePreview } from './CodePreview.tsx';
import { createCodeSuggest } from './CodeSuggest.tsx';
import { viewPlacement } from './create.ts';
import { colorHex, itemTitle, nodesCount, rowName, timestampLabel } from './format.ts';
import Icon from './Icon.tsx';
import { OutlineContext } from './outline.ts';
import OutlineRow from './OutlineRow.tsx';
import ViewHeader from './ViewHeader.tsx';

function flatIds(groups: readonly ViewGroup<OutlineNode>[]): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly OutlineNode[]): void => {
    for (const node of nodes) {
      out.push(node.item.id);
      walk(node.children);
    }
  };
  for (const group of groups) walk(group.rows);
  return out;
}

function OutlineGroup(props: {
  group: ViewGroup<OutlineNode>;
  def: ViewDef;
  fallbackLabel: string;
}) {
  const app = useContext(AppContext);
  const headingId = createUniqueId();
  // An area's group heads with the area's icon, when it has one.
  const area = () =>
    props.group.key.startsWith('area:') ? app.tables.areas[props.group.key.slice(5)] : undefined;
  return (
    <section class="group" aria-labelledby={props.group.label === null ? undefined : headingId}>
      <Show when={props.group.label !== null}>
        <h2 class="group-head" id={headingId}>
          <Show when={area()?.icon}>
            {(icon) => (
              <Icon
                name={`area-${icon()}`}
                class="area-icon"
                color={colorHex(area()?.color ?? null)}
              />
            )}
          </Show>
          <span>{props.group.label}</span>
          <span class="count">{nodesCount(props.group.rows, props.def)}</span>
        </h2>
      </Show>
      <ul
        role="tree"
        class="tree"
        aria-labelledby={props.group.label === null ? undefined : headingId}
        aria-label={props.group.label === null ? props.fallbackLabel : undefined}
      >
        <For each={props.group.rows} keyed={(node) => node.item.id}>
          {(node) => <OutlineRow node={node()} level={1} />}
        </For>
      </ul>
    </section>
  );
}

const TRASH_TYPE: Record<EntityRow['table'], string> = {
  areas: 'Area',
  items: 'Task',
  people: 'Person',
};

function TrashRow(props: { entry: EntityRow }) {
  const app = useContext(AppContext);
  const outline = useContext(OutlineContext);
  const ref = () => refOfRow(props.entry.table, props.entry.row);
  const name = (): string =>
    props.entry.table === 'items' ? itemTitle(props.entry.row) : rowName(props.entry.row);
  const metaId = createUniqueId();
  return (
    <li
      role="treeitem"
      aria-level={1}
      aria-label={name()}
      aria-describedby={metaId}
      tabindex={outline.tabStop() === props.entry.row.id ? 0 : -1}
      data-row-id={props.entry.row.id}
      data-row-type={ref().type}
      class="row-item"
    >
      <div class="row trash-row">
        <Show
          when={props.entry.table === 'areas' ? props.entry.row.icon : null}
          fallback={
            <Icon
              name={
                props.entry.table === 'areas'
                  ? 'area'
                  : props.entry.table === 'people'
                    ? 'person'
                    : 'check'
              }
              class="kind-icon"
            />
          }
        >
          {(icon) => (
            <Icon
              name={`area-${icon()}`}
              class="kind-icon"
              color={props.entry.table === 'areas' ? colorHex(props.entry.row.color) : null}
            />
          )}
        </Show>
        <span class="row-title-text">{name()}</span>
        <span class="row-meta" id={metaId}>
          <span class="chip quiet">{TRASH_TYPE[props.entry.table]}</span>
          <Show when={props.entry.row.deleted_at}>
            {(at) => <span class="muted">Deleted {timestampLabel(at())}</span>}
          </Show>
        </span>
        <button
          type="button"
          class="button small"
          tabindex={-1}
          onMouseDown={(event) => {
            event.preventDefault();
            event.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus();
          }}
          onClick={() => app.invoke('restore', ref())}
        >
          <Icon name="restore" />
          Restore
        </button>
        <button
          type="button"
          class="icon-button row-menu"
          tabindex={-1}
          aria-label={`Actions for “${name()}”`}
          aria-haspopup="menu"
          onMouseDown={(event) => {
            event.preventDefault();
            event.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus();
          }}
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
    </li>
  );
}

/**
 * The dashed "add" field at the end of the view: adds where the view adds rows (`n`), or where its
 * `+area @person !date` codes say, with the code being typed suggested and the codes previewed
 * under the field.
 */
function InlineAdd() {
  const app = useContext(AppContext);
  const [text, setText] = createSignal('');
  const preview = createMemo(() => codePreview(text(), app.tables, app.today()));
  const previewId = createUniqueId();
  let input!: HTMLInputElement;
  const clear = (): void => {
    input.value = '';
    setText('');
  };
  const suggest = createCodeSuggest({
    text,
    setText,
    input: () => input,
    tables: app.tables,
    today: app.today,
    onKeyDown: (event) => {
      // Escape clears and leaves the field, unless it only closed the suggestions.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      clear();
      input.blur();
    },
  });
  // `n` focuses this field.
  createEffect(
    () => app.addRequest(),
    (request) => {
      if (request) input.focus();
    },
    { defer: true },
  );
  return (
    <>
      <form
        class="inline-add"
        onSubmit={(event) => {
          event.preventDefault();
          const typed = input.value.trim();
          if (typed === '') return;
          // Bad codes create nothing: the text and its error stay to fix.
          if (app.addToView(typed) === null) {
            input.focus();
            return;
          }
          clear();
        }}
      >
        <Icon name="add" />
        <input
          ref={(el) => (input = el)}
          {...suggest.field}
          id="inline-add"
          type="text"
          class="inline-add-input"
          aria-label="New task"
          aria-invalid={preview()?.error ? 'true' : 'false'}
          aria-describedby={preview() ? previewId : undefined}
          placeholder="New task — +area @person !date"
          autocomplete="off"
          enterkeyhint="done"
        />
      </form>
      <suggest.List />
      <CodePreview id={previewId} content={preview()} />
    </>
  );
}

function TrashGroup(props: { group: ViewGroup<EntityRow>; fallbackLabel: string }) {
  const headingId = createUniqueId();
  return (
    <section class="group" aria-labelledby={props.group.label === null ? undefined : headingId}>
      <Show when={props.group.label !== null}>
        <h2 class="group-head" id={headingId}>
          <span>{props.group.label}</span>
          <span class="count">{props.group.rows.length}</span>
        </h2>
      </Show>
      <ul
        role="tree"
        class="tree"
        aria-labelledby={props.group.label === null ? undefined : headingId}
        aria-label={props.group.label === null ? props.fallbackLabel : undefined}
      >
        <For each={props.group.rows} keyed={(e) => `${e.table}:${e.row.id}`}>
          {(entry) => <TrashRow entry={entry()} />}
        </For>
      </ul>
    </section>
  );
}

export default function ViewPane() {
  const app = useContext(AppContext);
  const def = createMemo(() => app.focusDef());
  const result = createMemo(() => {
    const d = def();
    return d ? evaluateView(d, app.tables, { today: app.today() }) : null;
  });
  const outlineGroups = createMemo(() => {
    const r = result();
    return r?.type === 'outline' ? r.groups : null;
  });
  const trashGroups = createMemo(() => {
    const r = result();
    return r?.type === 'trash' ? r.groups : null;
  });
  const [active, setActive] = createSignal<string | null>(null);
  const order = createMemo(() => {
    const outline = outlineGroups();
    if (outline) return flatIds(outline);
    return (trashGroups() ?? []).flatMap((g) => g.rows.map((entry) => entry.row.id));
  });
  const tabStop = createMemo(() => {
    const ids = order();
    const current = active();
    return current !== null && ids.includes(current) ? current : (ids[0] ?? null);
  });
  const childCounts = createMemo(() => {
    const counts = new Map<string, { done: number; total: number }>();
    for (const item of Object.values(app.tables.items)) {
      if (item.parent_id === null || item.deleted_at !== null) continue;
      const c = counts.get(item.parent_id) ?? { done: 0, total: 0 };
      c.total += 1;
      if (item.status === 'done') c.done += 1;
      counts.set(item.parent_id, c);
    }
    return counts;
  });
  const title = (): string => {
    const f = app.focus();
    switch (f.kind) {
      case 'view':
        return f.view.name;
      case 'area':
        return rowName(f.area);
      case 'item':
        return itemTitle(f.item);
      case 'person':
        return rowName(f.person);
      case 'query':
        return queryTitle(app.tables, f.base);
      default:
        return '';
    }
  };

  return (
    <Show when={def()}>
      {(d) => (
        <section class="pane" aria-labelledby="pane-title">
          <ViewHeader />
          <OutlineContext value={{ tabStop, childCounts }}>
            <div
              id="outline"
              class="outline"
              onFocusIn={(event) => {
                const row = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
                if (row?.dataset.rowId) setActive(row.dataset.rowId);
              }}
            >
              <Show when={outlineGroups()}>
                {(groups) => (
                  <For
                    each={groups()}
                    keyed={(g) => g.key}
                    fallback={
                      <p class="empty">
                        Nothing here yet.
                        <Show when={viewPlacement(d())}> Press n to add a task.</Show>
                      </p>
                    }
                  >
                    {(group) => <OutlineGroup group={group()} def={d()} fallbackLabel={title()} />}
                  </For>
                )}
              </Show>
              <Show when={trashGroups()}>
                {(groups) => (
                  <For
                    each={groups()}
                    keyed={(g) => g.key}
                    fallback={<p class="empty">Trash is empty.</p>}
                  >
                    {(group) => <TrashGroup group={group()} fallbackLabel={title()} />}
                  </For>
                )}
              </Show>
            </div>
          </OutlineContext>
          <Show when={viewPlacement(d())}>
            <InlineAdd />
          </Show>
        </section>
      )}
    </Show>
  );
}
