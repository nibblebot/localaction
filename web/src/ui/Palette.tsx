// The command palette: actions for the current target (the focused row, else the focused view's own
// entity), navigation to views, areas, projects, tasks, and people, creation and quick add, view
// commands, and undo — each with its shortcut.
import { createMemo, createSignal, useContext } from 'solid-js';
import type { EntityRef } from '../actions/index.ts';
import { comparePosition, effectiveAreaId, isItemInTrash } from '../model/tree.ts';
import { AppContext } from './app.ts';
import Combobox, { type ComboOption } from './Combobox.tsx';
import Dialog from './Dialog.tsx';
import { actionEntries } from './entries.ts';
import { colorHex, itemRef, itemTitle, refName, rowName } from './format.ts';
import { rankEntries, type Rankable } from './rank.ts';
import type { Route } from './router.ts';
import { shortcutById, type ShortcutId } from './shortcuts.ts';
import { blankForm, formFromDef, liveViews, moveViewCommands } from './viewform.ts';

type Entry = ComboOption & Rankable;

const combo = (id: ShortcutId): string => shortcutById(id).keys[0]!;

export default function Palette(props: { target: EntityRef | null }) {
  const app = useContext(AppContext);
  const [query, setQuery] = createSignal('');

  /** Closes the palette, then runs `fn` (which may open another dialog or move focus). */
  const then = (fn: () => void) => () => {
    app.closeDialog();
    fn();
  };
  const go = (route: Route) => then(() => app.navigate(route, true));

  const base = createMemo(() => {
    const tables = app.tables;
    const entries: Entry[] = [];
    const add = (entry: Entry): void => void entries.push(entry);

    const target = props.target;
    if (target) {
      const name = refName(tables, target) ?? 'Untitled';
      for (const e of actionEntries(tables, target)) {
        add({
          id: `action:${e.key}`,
          label: e.label,
          group: `Actions on “${name}”`,
          combo: e.combo,
          keywords: e.action,
          run: then(() => app.runEntry(e, target)),
        });
      }
    }

    for (const view of liveViews(tables)) {
      add({
        id: `view:${view.id}`,
        label: view.name.trim() === '' ? 'Untitled view' : view.name,
        detail: 'View',
        group: 'Go to',
        icon:
          view.scope.type === 'inbox' ? 'inbox' : view.scope.type === 'trash' ? 'trash' : 'view',
        keywords: 'view open go',
        run: go({ type: 'view', id: view.id }),
      });
    }
    for (const area of Object.values(tables.areas).sort(comparePosition)) {
      if (area.deleted_at !== null) continue;
      add({
        id: `area:${area.id}`,
        label: rowName(area),
        detail: 'Area',
        group: 'Go to',
        dot: colorHex(area.color),
        keywords: 'area open go',
        run: go({ type: 'area', id: area.id }),
      });
    }
    for (const person of Object.values(tables.people)) {
      if (person.deleted_at !== null) continue;
      add({
        id: `person:${person.id}`,
        label: rowName(person),
        detail: 'Person',
        group: 'Go to',
        icon: 'person',
        keywords: 'person people open go',
        run: go({ type: 'person', id: person.id }),
      });
    }
    add({
      id: 'conflicts',
      label: 'Conflicts',
      group: 'Go to',
      icon: 'alert',
      keywords: 'conflict open go',
      run: go({ type: 'conflicts' }),
    });

    add({
      id: 'new-task',
      label: 'New task',
      detail: 'in this view',
      group: 'Create',
      icon: 'add',
      combo: combo('new-task'),
      keywords: 'add create task.create',
      run: then(() => app.requestAdd('task')),
    });
    add({
      id: 'new-project',
      label: 'New project',
      detail: 'in this view',
      group: 'Create',
      icon: 'project',
      combo: combo('new-project'),
      keywords: 'add create project.create',
      run: then(() => app.requestAdd('project')),
    });
    add({
      id: 'quick-add',
      label: 'Quick add to Inbox…',
      group: 'Create',
      icon: 'inbox',
      combo: combo('quick-add'),
      keywords: 'add create task capture',
      run: then(() => app.openDialog({ type: 'quick-add' })),
    });
    add({
      id: 'new-area',
      label: 'New area…',
      group: 'Create',
      icon: 'area',
      combo: combo('new-area'),
      keywords: 'add create area.create',
      run: then(() => app.openDialog({ type: 'new-area' })),
    });
    add({
      id: 'new-person',
      label: 'New person…',
      group: 'Create',
      icon: 'person',
      combo: combo('new-person'),
      keywords: 'add create person.create people',
      run: then(() => app.openDialog({ type: 'new-person' })),
    });

    add({
      id: 'view-new',
      label: 'New view…',
      group: 'Views',
      icon: 'view',
      keywords: 'create saved view',
      run: then(() => app.openDialog({ type: 'view-editor', viewId: null, form: blankForm() })),
    });
    const focus = app.focus();
    if (focus.kind === 'view') {
      const view = focus.view;
      const name = view.name.trim() === '' ? 'Untitled view' : view.name;
      add({
        id: 'view-edit',
        label: 'Edit view…',
        detail: name,
        group: 'Views',
        icon: 'settings',
        keywords: 'change filter scope group sort',
        run: then(() =>
          app.openDialog({
            type: 'view-editor',
            viewId: view.id,
            form: formFromDef(view.name, view),
          }),
        ),
      });
      add({
        id: 'view-delete',
        label: 'Delete view',
        detail: name,
        group: 'Views',
        icon: 'trash',
        keywords: 'remove',
        run: then(() => {
          const next = liveViews(app.engine.current()).find((v) => v.id !== view.id);
          app.commitCommands(`Deleted view “${name}”`, [
            { op: 'delete', table: 'views', id: view.id },
          ]);
          if (next) app.navigate({ type: 'view', id: next.id }, true);
        }),
      });
      for (const to of ['up', 'down'] as const) {
        if (!moveViewCommands(app.engine.current(), view.id, to)) continue;
        add({
          id: `view-move-${to}`,
          label: `Move view ${to}`,
          detail: name,
          group: 'Views',
          keywords: 'reorder position',
          run: then(() => {
            const commands = moveViewCommands(app.engine.current(), view.id, to);
            if (commands) app.commitCommands(`Moved view “${name}” ${to}`, commands);
          }),
        });
      }
    } else if (focus.kind === 'area' || focus.kind === 'item' || focus.kind === 'person') {
      const def = focus.def;
      const name = refName(tables, focus.ref) ?? 'Untitled';
      add({
        id: 'view-save',
        label: 'Save as view…',
        detail: name,
        group: 'Views',
        icon: 'view',
        keywords: 'create saved view',
        run: then(() =>
          app.openDialog({ type: 'view-editor', viewId: null, form: formFromDef(name, def) }),
        ),
      });
    }

    const undoLabel = app.undoLabel();
    if (undoLabel !== null) {
      add({
        id: 'undo',
        label: 'Undo',
        detail: undoLabel,
        group: 'General',
        icon: 'restore',
        combo: combo('undo'),
        run: then(() => app.undo()),
      });
    }
    add({
      id: 'help',
      label: 'Keyboard shortcuts',
      group: 'General',
      icon: 'keyboard',
      combo: combo('help'),
      keywords: 'help keys',
      run: then(() => app.openDialog({ type: 'help' })),
    });
    add({
      id: 'sync',
      label: 'Sync status',
      group: 'General',
      icon: 'retry',
      keywords: 'offline pending rejected storage',
      run: then(() => app.openDialog({ type: 'sync' })),
    });
    add({
      id: 'guide',
      label: 'Getting started',
      group: 'General',
      icon: 'guide',
      keywords: 'help onboarding learn tips features',
      run: then(() => app.openDialog({ type: 'guide' })),
    });
    add({
      id: 'tour',
      label: 'Take the tour',
      group: 'General',
      icon: 'guide',
      keywords: 'onboarding walkthrough tutorial intro',
      run: then(() => app.guide.startTour()),
    });
    return entries;
  });

  /** Projects and tasks, searchable once there is a query. */
  const items = createMemo(() => {
    const tables = app.tables;
    const entries: Entry[] = [];
    for (const item of Object.values(tables.items)) {
      if (isItemInTrash(tables, item)) continue;
      const areaId = effectiveAreaId(tables.items, item);
      const area = areaId === null ? null : tables.areas[areaId];
      const parent = item.parent_id === null ? null : tables.items[item.parent_id];
      entries.push({
        id: `item:${item.id}`,
        label: itemTitle(item),
        detail: [area ? rowName(area) : 'Inbox', parent ? itemTitle(parent) : null]
          .filter(Boolean)
          .join(' › '),
        group: 'Go to',
        icon: item.kind === 'project' ? 'project' : 'check',
        keywords: `${item.kind} open go`,
        run: go({ type: 'item', id: itemRef(item).id }),
      });
    }
    return entries;
  });

  const options = createMemo((): Entry[] => {
    const q = query().trim();
    if (q === '') return rankEntries(base(), '', 60);
    const ranked = rankEntries([...base(), ...items()], q, 50);
    ranked.push({
      id: 'quick-add-query',
      label: `Add to Inbox: “${q}”`,
      group: 'Quick add',
      icon: 'inbox',
      run: then(() => void app.addToInbox(q)),
    });
    return ranked;
  });

  return (
    <Dialog label="Command palette" class="palette" onClose={() => app.closeDialog()}>
      <Combobox
        label="Command"
        placeholder="Type a command, a name to open, or a task to add…"
        query={query()}
        onQuery={setQuery}
        options={options()}
        mac={app.mac}
      />
    </Dialog>
  );
}
