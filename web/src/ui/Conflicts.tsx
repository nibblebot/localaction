// The conflicts view (contract §7): every resolution the server recorded and not yet dismissed —
// the rule's summary, when, and the affected row — with dismiss and dismiss all (undoable).
import { createMemo, For, Show, useContext } from 'solid-js';
import { CONFLICT_RULES, type Command, type Conflict } from '../contract.ts';
import { AppContext } from './app.ts';
import { areaLabel, itemTitle, rowName, timestampLabel } from './format.ts';
import Icon from './Icon.tsx';
import { formatRoute, type Route } from './router.ts';

const SUMMARY: Record<string, string> = Object.fromEntries(
  CONFLICT_RULES.map((rule) => [rule.id, rule.summary]),
);

function AffectedRow(props: { conflict: Conflict }) {
  const app = useContext(AppContext);
  const target = createMemo((): { route: Route | null; name: string } => {
    const { row_table: table, row_id: id } = props.conflict;
    const t = app.tables;
    if (table === 'items' && t.items[id]) {
      return { route: { type: 'item', id }, name: itemTitle(t.items[id]) };
    }
    if (table === 'areas' && t.areas[id]) {
      return { route: { type: 'area', id }, name: areaLabel(t, t.areas[id]) };
    }
    if (table === 'people' && t.people[id]) {
      return { route: { type: 'person', id }, name: rowName(t.people[id]) };
    }
    if (table === 'views' && t.views[id])
      return { route: { type: 'view', id }, name: t.views[id].name };
    return { route: null, name: `${table}/${id}` };
  });
  return (
    <Show
      when={target().route}
      fallback={<span class="muted">{target().name} (not on this device)</span>}
    >
      {(route) => <a href={formatRoute(route())}>{target().name}</a>}
    </Show>
  );
}

export default function Conflicts() {
  const app = useContext(AppContext);
  const conflicts = createMemo(() =>
    Object.values(app.tables.conflicts)
      .filter((c) => c.deleted_at === null)
      .sort((a, b) => b.seq - a.seq || (a.id < b.id ? -1 : 1)),
  );
  const dismiss = (list: readonly Conflict[]): void => {
    const commands = list.map((c): Command => ({ op: 'delete', table: 'conflicts', id: c.id }));
    app.commitCommands(
      list.length === 1 ? 'Dismissed a conflict' : `Dismissed ${list.length} conflicts`,
      commands,
    );
  };
  return (
    <section class="pane" aria-labelledby="pane-title">
      <header class="pane-header">
        <div class="title-row">
          <h1 id="pane-title" class="pane-title" tabindex="-1">
            Conflicts
          </h1>
          <Show when={conflicts().length > 1}>
            <button type="button" class="button small" onClick={() => dismiss(conflicts())}>
              Dismiss all
            </button>
          </Show>
        </div>
        <p class="muted">
          When changes from different devices collide, the server resolves them by fixed rules and
          records each resolution here. Nothing is dropped silently.
        </p>
      </header>
      <Show when={conflicts().length > 0} fallback={<p class="empty">No conflicts.</p>}>
        <ul class="conflict-list">
          <For each={conflicts()} keyed={(c) => c.id}>
            {(conflict) => (
              <li class="conflict">
                <Icon name="alert" class="conflict-icon" />
                <div class="conflict-body" id={`conflict-${conflict().id}`}>
                  <p class="conflict-summary">{SUMMARY[conflict().rule] ?? conflict().rule}</p>
                  <p class="muted">
                    <AffectedRow conflict={conflict()} /> · {conflict().op} ·{' '}
                    <time datetime={conflict().created_at}>
                      {timestampLabel(conflict().created_at)}
                    </time>
                  </p>
                </div>
                <button
                  type="button"
                  class="button small"
                  aria-describedby={`conflict-${conflict().id}`}
                  onClick={() => dismiss([conflict()])}
                >
                  Dismiss
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
