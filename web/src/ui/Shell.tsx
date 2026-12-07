// The app shell: navigation (sidebar, or a drawer below 768px), the main pane with one focused view,
// the bottom thumb bar on narrow screens, the toast, the open dialog, and the keyboard dispatcher.
import { onSettled, Show, useContext } from 'solid-js';
import { checkAction } from '../actions/index.ts';
import { AppContext, rowElementRef, type App } from './app.ts';
import Coach from './Coach.tsx';
import Dialogs from './Dialogs.tsx';
import { isEditing, outlineRows } from './dom.ts';
import Icon from './Icon.tsx';
import MainPane from './MainPane.tsx';
import Nav from './Nav.tsx';
import { localDay } from '../views/index.ts';
import { resolveShortcut, type ShortcutId } from './shortcuts.ts';
import SyncBadge from './SyncBadge.tsx';
import Toast from './Toast.tsx';

/** Moves focus among outline rows; from outside the outline, Down/Home enter at the top. */
function moveRowFocus(from: HTMLElement | null, to: 'previous' | 'next' | 'first' | 'last'): void {
  const rows = outlineRows();
  if (rows.length === 0) return;
  const at = from ? rows.indexOf(from) : -1;
  let next: HTMLElement | undefined;
  if (to === 'first' || (at < 0 && to === 'next')) next = rows[0];
  else if (to === 'last' || (at < 0 && to === 'previous')) next = rows.at(-1);
  else next = rows[to === 'next' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1)];
  next?.focus();
  next?.scrollIntoView({ block: 'nearest' });
}

/** Whether Tab / Shift+Tab on `row` can indent / outdent it. */
function tabApplies(app: App, action: 'indent' | 'outdent', row: HTMLElement | null): boolean {
  const ref = row ? rowElementRef(row) : null;
  return ref !== null && checkAction(app.engine.current(), action, ref).ok;
}

/** Runs a shortcut on its target: the focused row, else the focused view's own entity. */
function runShortcut(app: App, id: ShortcutId, row: HTMLElement | null): void {
  const ref = row ? rowElementRef(row) : app.headerRef();
  const tables = app.engine.current();
  switch (id) {
    case 'palette':
      app.openPalette();
      return;
    case 'undo':
      app.undo();
      return;
    case 'help':
      app.openDialog({ type: 'help' });
      return;
    case 'quick-add':
      app.openDialog({ type: 'quick-add' });
      return;
    case 'new-task':
      app.requestAdd('task');
      return;
    case 'new-project':
      app.requestAdd('project');
      return;
    case 'new-area':
      app.openDialog({ type: 'new-area' });
      return;
    case 'new-person':
      app.openDialog({ type: 'new-person' });
      return;
    case 'row-previous':
    case 'row-next':
    case 'row-first':
    case 'row-last':
      moveRowFocus(row, id.slice(4) as 'previous' | 'next' | 'first' | 'last');
      return;
    case 'leave-outline':
      (document.getElementById('inline-add') ?? document.getElementById('main'))?.focus();
      return;
    case 'row-menu':
      if (ref) {
        const rect = row?.querySelector('.row-menu')?.getBoundingClientRect() ?? null;
        app.openDialog({ type: 'menu', ref, anchor: rect });
      }
      return;
  }
  if (!ref) return;
  switch (id) {
    case 'rename':
      app.invoke('rename', ref);
      return;
    case 'add-below': {
      const item = tables.items[ref.id];
      if (item) app.addSibling(item);
      return;
    }
    case 'open':
      app.invoke('open', ref);
      return;
    case 'complete-toggle':
      app.invoke(checkAction(tables, 'complete', ref).ok ? 'complete' : 'reopen', ref);
      return;
    case 'backlog-toggle':
      app.invoke(
        checkAction(tables, 'backlog.send', ref).ok ? 'backlog.send' : 'backlog.restore',
        ref,
      );
      return;
    case 'indent':
      app.invoke('indent', ref);
      return;
    case 'outdent':
      app.invoke('outdent', ref);
      return;
    case 'move-up':
      app.invoke('reorder', ref, { to: 'up' });
      return;
    case 'move-down':
      app.invoke('reorder', ref, { to: 'down' });
      return;
    case 'move-to':
      app.moveTo(ref);
      return;
    case 'date-set':
      app.invoke('date.set', ref);
      return;
    case 'date-clear':
      app.invoke('date.clear', ref);
      return;
    case 'assign':
      app.invoke('assignee.set', ref);
      return;
    case 'unassign':
      app.invoke('assignee.clear', ref);
      return;
    case 'note':
      app.invoke('note.edit', ref);
      return;
    case 'color':
      app.invoke('color.set', ref);
      return;
    case 'child-add':
      app.invoke('child.add', ref);
      return;
    case 'convert':
      app.invoke(
        checkAction(tables, 'convert.to_project', ref).ok
          ? 'convert.to_project'
          : 'convert.to_task',
        ref,
      );
      return;
    case 'delete':
      app.invoke('delete', ref);
      return;
    case 'restore':
      app.invoke('restore', ref);
      return;
  }
}

export default function Shell() {
  const app = useContext(AppContext);

  onSettled(() => {
    app.syncHash();
    const onHash = (): void => app.syncHash();
    const media = window.matchMedia('(max-width: 767px)');
    const onMedia = (): void => {
      app.setNarrow(media.matches);
      if (!media.matches && app.dialog()?.type === 'drawer') app.closeDialog();
    };
    onMedia();
    const tick = setInterval(() => {
      const day = localDay(new Date());
      if (day !== app.today()) app.setToday(day);
    }, 30_000);
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const row = target?.matches('[role="treeitem"]') ? target : null;
      const onPage = target === null || target === document.body || target.id === 'main';
      const shortcut = resolveShortcut(
        event,
        {
          editing: isEditing(target),
          dialog: app.dialog() !== null || target?.closest('dialog') != null,
          target: row ? 'row' : onPage ? 'header' : 'none',
        },
        app.mac,
      );
      if (!shortcut) return;
      // Tab indents (Shift+Tab outdents) where that applies; elsewhere it moves focus as usual,
      // so keyboard users are never stuck on a row.
      if (
        (shortcut.id === 'indent' || shortcut.id === 'outdent') &&
        !tabApplies(app, shortcut.id, row)
      ) {
        return;
      }
      event.preventDefault();
      runShortcut(app, shortcut.id, row);
    };
    // The guide tips shortcuts only for actions done with the pointer.
    const onPointerInput = (): void => app.guide.setPointerInput(true);
    const onKeyInput = (): void => app.guide.setPointerInput(false);
    window.addEventListener('hashchange', onHash);
    media.addEventListener('change', onMedia);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerInput, true);
    document.addEventListener('keydown', onKeyInput, true);
    return () => {
      window.removeEventListener('hashchange', onHash);
      media.removeEventListener('change', onMedia);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerInput, true);
      document.removeEventListener('keydown', onKeyInput, true);
      clearInterval(tick);
    };
  });

  return (
    <div class={['shell', { narrow: app.narrow() }]}>
      <Show when={!app.narrow()}>
        <aside class="sidebar">
          <Nav />
        </aside>
      </Show>
      <main id="main" class="main" tabindex="-1">
        <Show when={app.narrow()}>
          <header class="topbar">
            <span class="brand">LocalAction</span>
            <SyncBadge />
          </header>
        </Show>
        <MainPane />
      </main>
      <Show when={app.narrow()}>
        <nav class="thumbbar" aria-label="Quick actions">
          <button
            type="button"
            class="thumb-button"
            aria-haspopup="dialog"
            data-guide="menu"
            onClick={() => app.openDialog({ type: 'drawer' })}
          >
            <Icon name="menu" />
            <span>Menu</span>
          </button>
          <button
            type="button"
            class="thumb-button"
            aria-haspopup="dialog"
            data-guide="search"
            onClick={() => app.openPalette()}
          >
            <Icon name="search" />
            <span>Search</span>
          </button>
          <button
            type="button"
            class="thumb-button primary"
            aria-haspopup="dialog"
            data-guide="quick-add"
            onClick={() => app.openDialog({ type: 'quick-add' })}
          >
            <Icon name="add" />
            <span>Quick add</span>
          </button>
        </nav>
      </Show>
      <Dialogs />
      <Toast />
      <Coach />
    </div>
  );
}
