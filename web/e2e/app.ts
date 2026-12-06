// Drives the app as its user does: on desktop with the keyboard, the palette, and the pointer; on
// the Android device with taps (the row menu is the touch path to every action, contract §10).
// Locators go by role and accessible name, as assistive technology sees the app.
import { expect, type Locator, type Page } from '@playwright/test';
import type { E2EServer } from './server.ts';

export class AppDriver {
  readonly page: Page;
  readonly server: E2EServer;
  /** The Android device project: touch input, narrow layout. */
  readonly mobile: boolean;

  constructor(page: Page, server: E2EServer, mobile: boolean) {
    this.page = page;
    this.server = server;
    this.mobile = mobile;
  }

  /** Opens the app with the server's `#token=` link, waits until it is in sync, then goes to `hash`. */
  async open(hash?: string): Promise<void> {
    await this.page.goto(`/#token=${this.server.token}`);
    await expect(this.badge).toHaveText('Synced');
    if (hash !== undefined) await this.go(hash);
  }

  /** Goes to a route (`#/v/inbox`, `#/i/<id>`, …) the way a link or bookmark does. */
  async go(hash: string): Promise<void> {
    await this.page.evaluate((h) => (location.hash = h), hash);
    await expect.poll(() => this.page.evaluate(() => location.hash)).toBe(hash);
  }

  /** The sync badge: the engine's phase in words, plus pending and rejected counts. */
  get badge(): Locator {
    return this.page.locator('.sync-badge');
  }

  /** The toast's message. */
  get toast(): Locator {
    return this.page.locator('.toast-message');
  }

  /** The focused view's title. */
  get title(): Locator {
    return this.page.locator('#pane-title');
  }

  /** The outline row titled `title` (its nested rows included). */
  row(title: string): Locator {
    return this.page.getByRole('treeitem', { name: title, exact: true });
  }

  /** The open dialog called `name`. */
  dialog(name: string | RegExp): Locator {
    return this.page.getByRole('dialog', { name });
  }

  /** A click on desktop, a tap on the device. */
  async press(target: Locator): Promise<void> {
    if (this.mobile) await target.tap();
    else await target.click();
  }

  /** Focuses the row titled `title`, as arrow keys or a click would. */
  async focusRow(title: string): Promise<void> {
    const row = this.row(title);
    await row.focus();
    await expect(row).toBeFocused();
  }

  /** Presses `keys` on the row titled `title`. */
  async rowKey(title: string, keys: string): Promise<void> {
    await this.focusRow(title);
    await this.page.keyboard.press(keys);
  }

  /** Opens the row menu of `title` (its "…" button) and picks `entry`. */
  async rowMenu(title: string, entry: string): Promise<void> {
    const row = this.row(title);
    await this.press(row.getByRole('button', { name: `Actions for “${title}”`, exact: true }));
    await this.menuEntry(entry);
  }

  /** Opens the focused view's own menu (its header "…" button for `name`) and picks `entry`. */
  async headerMenu(name: string, entry: string): Promise<void> {
    const header = this.page.locator('.pane-header');
    await this.press(header.getByRole('button', { name: `Actions for “${name}”`, exact: true }));
    await this.menuEntry(entry);
  }

  private async menuEntry(entry: string): Promise<void> {
    const item = this.page.getByRole('menu').getByRole('menuitem', { name: entry, exact: true });
    await this.press(item);
    await expect(this.page.getByRole('menu')).toHaveCount(0);
  }

  /**
   * Runs the palette entry `option` for `query`: Mod+K, type, check the entry is the highlighted
   * one, Enter. On the device: the Search button, type, tap the entry.
   */
  async palette(query: string, option: string | RegExp): Promise<void> {
    if (this.mobile) {
      await this.press(this.page.getByRole('button', { name: 'Search', exact: true }));
    } else {
      await this.page.keyboard.press('ControlOrMeta+k');
    }
    const palette = this.dialog('Command palette');
    await palette.getByRole('combobox', { name: 'Command' }).fill(query);
    if (this.mobile) {
      await this.press(palette.getByRole('option', { name: option }).first());
    } else {
      await expect(palette.getByRole('option', { selected: true })).toContainText(option);
      await this.page.keyboard.press('Enter');
    }
    await expect(palette).toHaveCount(0);
  }

  /** Opens the navigation: the sidebar is always there on desktop, the drawer opens on the device. */
  async nav(): Promise<Locator> {
    if (this.mobile) {
      await this.press(this.page.getByRole('button', { name: 'Menu', exact: true }));
      return this.dialog('Navigation').getByRole('navigation', { name: 'Main' });
    }
    return this.page.getByRole('navigation', { name: 'Main' });
  }

  /**
   * Checks that `target` has focus and shows a focus indicator: an outline on it (or, for an
   * outline row, on its visible line), or an accent border on it or on the field box around it
   * (the add field, the palette and picker search).
   */
  async expectFocusRing(target: Locator): Promise<void> {
    await expect(target).toBeFocused();
    await expect
      .poll(() => this.page.evaluate(focusRing), { message: 'a visible focus ring' })
      .not.toBeNull();
  }
}

/** Describes the focus indicator of the focused element, or null when it shows none. Runs in the page. */
function focusRing(): string | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const probe = document.createElement('div');
  document.body.append(probe);
  const accents = new Set(
    ['--accent', '--accent-border'].map((name) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
    }),
  );
  probe.remove();
  const boxes = [
    el,
    el.matches('[role="treeitem"]') ? el.querySelector(':scope > .row') : null,
    el.closest('.inline-add, .combobox-field'),
  ];
  for (const box of boxes) {
    if (!(box instanceof HTMLElement)) continue;
    const style = getComputedStyle(box);
    const name = `${box.tagName.toLowerCase()}.${[...box.classList].join('.')}`;
    if (
      style.outlineStyle !== 'none' &&
      parseFloat(style.outlineWidth) > 0 &&
      style.outlineColor !== 'rgba(0, 0, 0, 0)'
    ) {
      return `${style.outlineWidth} outline on ${name}`;
    }
    const sides = [style.borderTopColor, style.borderRightColor, style.borderBottomColor];
    if (parseFloat(style.borderTopWidth) > 0 && sides.every((color) => accents.has(color))) {
      return `accent border on ${name}`;
    }
  }
  return null;
}
