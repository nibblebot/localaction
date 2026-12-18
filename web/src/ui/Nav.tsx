// Navigation: saved views (by position, live counts), areas (colour dot, name, open count; a
// sub-area nests under its parent), people, Conflicts, and "New view". The same list renders in the
// sidebar and in the mobile drawer.
import type { JSX } from '@solidjs/web';
import { createMemo, createUniqueId, For, Show, useContext } from 'solid-js';
import type { Area, Person, View } from '../contract.ts';
import { areaOutline, areaPath, comparePosition, subAreas } from '../model/tree.ts';
import { evaluateView, personFocusView, type ViewDef } from '../views/index.ts';
import { AppContext } from './app.ts';
import { colorHex, resultCount, rowName, viewIcon } from './format.ts';
import Icon from './Icon.tsx';
import { formatRoute, sameRoute, type Route } from './router.ts';
import { shortcutById, formatCombo } from './shortcuts.ts';
import SyncBadge from './SyncBadge.tsx';
import { blankForm } from './viewform.ts';

function NavLink(props: {
  route: Route;
  label: string;
  count?: number;
  icon?: JSX.Element;
  inDrawer: boolean;
  /** Anchor name for the onboarding guide (`data-guide`). */
  guide?: string;
  /** Nested rows shown under the link, inside the same list item. */
  children?: JSX.Element;
}) {
  const app = useContext(AppContext);
  const countId = createUniqueId();
  // A draft (query route) keeps the link of the view it edits highlighted.
  const active = (): boolean => {
    const route = app.route();
    return sameRoute(route.type === 'query' && route.base ? route.base : route, props.route);
  };
  return (
    <li data-guide={props.guide}>
      <a
        class={['nav-link', { active: active() }]}
        href={formatRoute(props.route)}
        aria-current={active() ? 'page' : undefined}
        aria-describedby={props.count ? countId : undefined}
        onClick={(event) => {
          // In the drawer, close it as the link navigates.
          if (!props.inDrawer || event.button !== 0 || event.metaKey || event.ctrlKey) return;
          if (event.shiftKey || event.altKey) return;
          event.preventDefault();
          app.navigate(props.route);
          app.closeDialog();
        }}
      >
        {props.icon}
        <span class="nav-label">{props.label}</span>
        <Show when={props.count}>
          <span id={countId} class="count" aria-hidden="true">
            {props.count}
          </span>
        </Show>
      </a>
      {props.children}
    </li>
  );
}

function ViewLink(props: { view: View; inDrawer: boolean }) {
  const app = useContext(AppContext);
  const count = createMemo(() =>
    resultCount(evaluateView(props.view, app.tables, { today: app.today() }), props.view),
  );
  return (
    <NavLink
      route={{ type: 'view', id: props.view.id }}
      label={props.view.name.trim() === '' ? 'Untitled view' : props.view.name}
      count={count()}
      icon={<Icon name={viewIcon(props.view)} />}
      inDrawer={props.inDrawer}
    />
  );
}

/** An area's link; a top-level area carries its sub-areas as a nested list under it. */
function AreaLink(props: { area: Area; inDrawer: boolean; sub?: boolean }) {
  const app = useContext(AppContext);
  const subs = createMemo(() =>
    props.sub ? [] : subAreas(app.tables.areas, props.area.id).filter((a) => a.deleted_at === null),
  );
  const count = createMemo(() => {
    const def: ViewDef = {
      scope: { type: 'area', id: props.area.id },
      filter: { status: ['open'] },
      group_by: 'none',
      sort: 'position',
    };
    return resultCount(evaluateView(def, app.tables, { today: app.today() }), def);
  });
  return (
    <NavLink
      route={{ type: 'area', id: props.area.id }}
      label={rowName(props.area)}
      count={count()}
      icon={
        <span
          class="dot"
          style={{ background: colorHex(props.area.color) ?? 'transparent' }}
          aria-hidden="true"
        />
      }
      inDrawer={props.inDrawer}
    >
      <Show when={subs().length > 0}>
        <ul class="nav-list nav-sub" aria-label={`Areas in ${rowName(props.area)}`}>
          <For each={subs()} keyed={(a) => a.id}>
            {(area) => <AreaLink area={area()} inDrawer={props.inDrawer} sub />}
          </For>
        </ul>
      </Show>
    </NavLink>
  );
}

function PersonLink(props: { person: Person; inDrawer: boolean }) {
  const app = useContext(AppContext);
  const count = createMemo(() => {
    const def = personFocusView(props.person.id);
    return resultCount(evaluateView(def, app.tables, { today: app.today() }), def);
  });
  return (
    <NavLink
      route={{ type: 'person', id: props.person.id }}
      label={rowName(props.person)}
      count={count()}
      icon={<Icon name="person" />}
      inDrawer={props.inDrawer}
    />
  );
}

export default function Nav(props: { inDrawer?: boolean }) {
  const app = useContext(AppContext);
  const inDrawer = (): boolean => props.inDrawer === true;
  const views = createMemo(() =>
    Object.values(app.tables.views)
      .filter((v) => v.deleted_at === null)
      .sort(comparePosition),
  );
  // The top-level areas in outline order; each link nests its own sub-areas.
  const areas = createMemo(() =>
    areaOutline(app.tables.areas).filter(
      (a) => a.deleted_at === null && areaPath(app.tables.areas, a).length === 1,
    ),
  );
  const people = createMemo(() =>
    Object.values(app.tables.people)
      .filter((p) => p.deleted_at === null)
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)),
  );
  const conflicts = createMemo(
    () => Object.values(app.tables.conflicts).filter((c) => c.deleted_at === null).length,
  );
  const ids = { views: createUniqueId(), areas: createUniqueId(), people: createUniqueId() };

  return (
    <nav class="nav" aria-label="Main">
      <div class="nav-head">
        <span class="brand">LocalAction</span>
      </div>
      <Show when={!app.narrow()}>
        <button
          type="button"
          class="nav-search"
          aria-haspopup="dialog"
          data-guide="search"
          onClick={() => app.openPalette()}
        >
          <Icon name="search" />
          <span>Search…</span>
          <kbd>{formatCombo(shortcutById('palette').keys[0]!, app.mac)}</kbd>
        </button>
      </Show>
      <section class="nav-section" aria-labelledby={ids.views} data-guide="views">
        <div class="nav-section-head">
          <h2 id={ids.views}>Views</h2>
        </div>
        <ul class="nav-list">
          <For each={views()} keyed={(v) => v.id}>
            {(view) => <ViewLink view={view()} inDrawer={inDrawer()} />}
          </For>
          <li>
            <button
              type="button"
              class="nav-link nav-new"
              aria-haspopup="dialog"
              onClick={() =>
                app.openDialog({ type: 'view-editor', viewId: null, form: blankForm() })
              }
            >
              <Icon name="add" />
              <span class="nav-label">New view</span>
            </button>
          </li>
        </ul>
      </section>
      <section class="nav-section" aria-labelledby={ids.areas} data-guide="areas">
        <div class="nav-section-head">
          <h2 id={ids.areas}>Areas</h2>
          <button
            type="button"
            class="icon-button"
            aria-label="New area"
            aria-haspopup="dialog"
            onClick={() => app.openDialog({ type: 'new-area' })}
          >
            <Icon name="add" />
          </button>
        </div>
        <ul class="nav-list">
          <For
            each={areas()}
            keyed={(a) => a.id}
            fallback={<li class="nav-empty">No areas yet</li>}
          >
            {(area) => <AreaLink area={area()} inDrawer={inDrawer()} />}
          </For>
        </ul>
      </section>
      <section class="nav-section" aria-labelledby={ids.people} data-guide="people">
        <div class="nav-section-head">
          <h2 id={ids.people}>People</h2>
          <button
            type="button"
            class="icon-button"
            aria-label="New person"
            aria-haspopup="dialog"
            onClick={() => app.openDialog({ type: 'new-person' })}
          >
            <Icon name="add" />
          </button>
        </div>
        <ul class="nav-list">
          <For
            each={people()}
            keyed={(p) => p.id}
            fallback={<li class="nav-empty">No people yet</li>}
          >
            {(person) => <PersonLink person={person()} inDrawer={inDrawer()} />}
          </For>
        </ul>
      </section>
      <section class="nav-section">
        <ul class="nav-list">
          <NavLink
            route={{ type: 'conflicts' }}
            label="Conflicts"
            count={conflicts()}
            icon={<Icon name="alert" />}
            inDrawer={inDrawer()}
            guide="conflicts"
          />
        </ul>
      </section>
      <footer class="nav-footer">
        <SyncBadge />
        <button
          type="button"
          class="icon-button"
          aria-label="Getting started"
          aria-haspopup="dialog"
          onClick={() => app.openDialog({ type: 'guide' })}
        >
          <Icon name="guide" />
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label="Keyboard shortcuts"
          aria-haspopup="dialog"
          data-guide="help"
          onClick={() => app.openDialog({ type: 'help' })}
        >
          <Icon name="keyboard" />
        </button>
      </footer>
    </nav>
  );
}
