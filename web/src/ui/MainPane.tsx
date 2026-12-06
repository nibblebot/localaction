// The main pane: one focused view (saved view, area, project, task, person), or the conflicts list.
import { Match, Switch, useContext } from 'solid-js';
import { AppContext } from './app.ts';
import Conflicts from './Conflicts.tsx';
import ViewPane from './ViewPane.tsx';

export default function MainPane() {
  const app = useContext(AppContext);
  const missingLabel = (): string => {
    const f = app.focus();
    if (f.kind !== 'missing' || f.route.type === 'conflicts') return '';
    return { view: 'view', area: 'area', item: 'item', person: 'person' }[f.route.type];
  };
  return (
    <Switch>
      <Match when={app.focus().kind === 'conflicts'}>
        <Conflicts />
      </Match>
      <Match when={app.focus().kind === 'missing'}>
        <section class="pane">
          <h1 class="pane-title" tabindex="-1">
            Not found
          </h1>
          <p class="empty">
            This {missingLabel()} does not exist on this device (yet). It may still be syncing, or
            it was removed. <a href="#/v/inbox">Go to Inbox</a>
          </p>
        </section>
      </Match>
      <Match when={app.focus().kind !== 'conflicts' && app.focus().kind !== 'missing'}>
        <ViewPane />
      </Match>
    </Switch>
  );
}
