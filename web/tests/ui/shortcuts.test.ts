import { describe, expect, test } from 'bun:test';
import type { ActionId } from '../../src/actions/index.ts';
import { ACTIONS } from '../../src/contract.ts';
import {
  comboKeys,
  comboOf,
  formatCombo,
  isMacPlatform,
  resolveShortcut,
  SHORTCUTS,
  shortcutForAction,
  type KeyInput,
  type ShortcutContext,
} from '../../src/ui/shortcuts.ts';

function key(k: string, mods: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput {
  return { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

const onRow: ShortcutContext = { editing: false, dialog: false, target: 'row' };
const onPage: ShortcutContext = { editing: false, dialog: false, target: 'header' };
const onControl: ShortcutContext = { editing: false, dialog: false, target: 'none' };

describe('comboOf', () => {
  test('Mod is Control off Apple platforms and Command on them', () => {
    expect(comboOf(key('k', { ctrlKey: true }), false)).toBe('Mod+k');
    expect(comboOf(key('k', { metaKey: true }), true)).toBe('Mod+k');
    expect(comboOf(key('k', { metaKey: true }), false)).toBe('Meta+k');
    expect(comboOf(key('k', { ctrlKey: true }), true)).toBe('Ctrl+k');
  });

  test('letters fold to lowercase with Shift as a modifier', () => {
    expect(comboOf(key('A', { shiftKey: true }), false)).toBe('Shift+a');
    expect(comboOf(key('Z', { ctrlKey: true, shiftKey: true }), false)).toBe('Mod+Shift+z');
    // Caps Lock alone gives an uppercase key without Shift.
    expect(comboOf(key('N'), false)).toBe('n');
  });

  test('punctuation drops the Shift that typing it implies', () => {
    expect(comboOf(key('?', { shiftKey: true }), false)).toBe('?');
  });

  test('named keys keep Shift and Alt', () => {
    expect(comboOf(key('Tab', { shiftKey: true }), false)).toBe('Shift+Tab');
    expect(comboOf(key('ArrowUp', { altKey: true, shiftKey: true }), true)).toBe(
      'Alt+Shift+ArrowUp',
    );
    expect(comboOf(key(' '), false)).toBe('Space');
  });

  test('bare modifiers and dead keys are not combos', () => {
    for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified', '']) {
      expect(comboOf(key(k), false)).toBeNull();
    }
  });
});

describe('resolveShortcut', () => {
  const id = (event: KeyInput, context: ShortcutContext, mac = false) =>
    resolveShortcut(event, context, mac)?.id ?? null;

  test('never fires while text is being edited or a dialog is open', () => {
    for (const context of [
      { ...onRow, editing: true },
      { ...onPage, dialog: true },
    ]) {
      expect(id(key('k', { ctrlKey: true }), context)).toBeNull();
      expect(id(key('z', { ctrlKey: true }), context)).toBeNull();
      expect(id(key('Delete'), context)).toBeNull();
      expect(id(key('n'), context)).toBeNull();
    }
  });

  test('global keys work anywhere else', () => {
    for (const context of [onRow, onPage, onControl]) {
      expect(id(key('k', { ctrlKey: true }), context)).toBe('palette');
      expect(id(key('z', { ctrlKey: true }), context)).toBe('undo');
      expect(id(key('?', { shiftKey: true }), context)).toBe('help');
      expect(id(key('q'), context)).toBe('quick-add');
    }
    expect(id(key('k', { metaKey: true }), onPage, true)).toBe('palette');
  });

  test('target keys work on a row or the page, not on a focused control', () => {
    expect(id(key('Delete'), onRow)).toBe('delete');
    expect(id(key('Delete'), onPage)).toBe('delete');
    expect(id(key('Delete'), onControl)).toBeNull();
    expect(id(key('Enter'), onControl)).toBeNull();
    expect(id(key('ArrowDown'), onPage)).toBe('row-next');
    expect(id(key('ArrowUp', { altKey: true, shiftKey: true }), onRow)).toBe('move-up');
  });

  test('row keys (Tab, Space) only on a row, so page focus order and scrolling stay native', () => {
    expect(id(key('Tab'), onRow)).toBe('indent');
    expect(id(key('Tab', { shiftKey: true }), onRow)).toBe('outdent');
    expect(id(key(' '), onRow)).toBe('complete-toggle');
    expect(id(key('Enter', { shiftKey: true }), onRow)).toBe('add-below');
    for (const context of [onPage, onControl]) {
      expect(id(key('Tab'), context)).toBeNull();
      expect(id(key(' '), context)).toBeNull();
    }
  });

  test('unbound keys and modifier variants pass through', () => {
    expect(id(key('j'), onRow)).toBeNull();
    expect(id(key('d', { ctrlKey: true }), onRow)).toBeNull();
    expect(id(key('Tab', { ctrlKey: true }), onRow)).toBeNull();
  });
});

describe('the shortcut map', () => {
  test('every combo is bound once', () => {
    const combos = SHORTCUTS.flatMap((s) => s.keys);
    expect(new Set(combos).size).toBe(combos.length);
  });

  test('every registry action has a shortcut', () => {
    const missing = ACTIONS.map((a) => a.id as ActionId).filter((a) => !shortcutForAction(a));
    expect(missing).toEqual([]);
  });

  test('combo display', () => {
    expect(formatCombo('Mod+k', true)).toBe('⌘K');
    expect(formatCombo('Mod+k', false)).toBe('Ctrl+K');
    expect(comboKeys('Alt+Shift+ArrowUp', false)).toEqual(['Alt', 'Shift', '↑']);
    expect(comboKeys('Alt+Shift+ArrowUp', true)).toEqual(['⌥', '⇧', '↑']);
    expect(comboKeys('?', false)).toEqual(['?']);
    // A bare letter must not read as Shift+letter, which is a different shortcut.
    expect(comboKeys('d', false)).toEqual(['d']);
    expect(comboKeys('Shift+d', false)).toEqual(['Shift', 'D']);
    expect(comboKeys('Shift+d', true)).toEqual(['⇧', 'D']);
  });

  test('platform detection', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('iPhone')).toBe(true);
    expect(isMacPlatform('Linux x86_64')).toBe(false);
    expect(isMacPlatform('Win32')).toBe(false);
  });
});
