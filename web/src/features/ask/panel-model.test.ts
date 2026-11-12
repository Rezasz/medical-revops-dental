import { describe, expect, it } from 'vitest';
import { containerFor, DOCK_MIN_PX, DOCK_QUERY, focusAfterClose, isWide, navigateEffect, pageInert, PANEL_PX, panelKey, usesPaletteKeys, type PanelMode } from './panel-model';

const MODES: PanelMode[] = ['search', 'box', 'docked'];
const cmdK = { key: 'k', metaKey: true };
const ctrlK = { key: 'K', ctrlKey: true };
const esc = { key: 'Escape' };

describe('the docking line', () => {
  it('is 1024 px wide, with a 440 px panel', () => {
    expect(DOCK_MIN_PX).toBe(1024);
    expect(PANEL_PX).toBe(440);
    expect(DOCK_QUERY).toBe('(min-width: 1024px)');
  });

  it('counts 1024 px as wide and 1023 px as not', () => {
    expect(isWide(1024)).toBe(true);
    expect(isWide(1023)).toBe(false);
    expect(isWide(1440)).toBe(true);
    expect(isWide(390)).toBe(false);
  });
});

describe('the container', () => {
  it('is the palette box while searching, wide or not', () => {
    expect(containerFor(false, true)).toBe('search');
    expect(containerFor(false, false)).toBe('search');
  });

  it('docks an ask from 1024 px wide', () => {
    expect(containerFor(true, true)).toBe('docked');
  });

  it('keeps an ask in the palette box below 1024 px', () => {
    expect(containerFor(true, false)).toBe('box');
  });

  it('moves the same ask to the other container when the width crosses the line', () => {
    // `asking` is the thread's own flag and does not change with the width, so the thread keeps its messages.
    const asking = true;
    expect(containerFor(asking, true)).toBe('docked');
    expect(containerFor(asking, isWide(900))).toBe('box');
    expect(containerFor(asking, isWide(1100))).toBe('docked');
  });
});

describe('the page behind', () => {
  it('is inert for search and for the palette box thread, and live when docked', () => {
    expect(pageInert('search')).toBe(true);
    expect(pageInert('box')).toBe(true);
    expect(pageInert('docked')).toBe(false);
  });
});

describe('the keys', () => {
  it('leaves search and the palette box thread to the palette handler', () => {
    for (const mode of ['search', 'box'] as const) {
      expect(usesPaletteKeys(mode)).toBe(true);
      expect(panelKey(mode, esc, true)).toBe('none');
      expect(panelKey(mode, cmdK, false)).toBe('none');
    }
  });

  it('keeps every page key away from the palette handler while docked', () => {
    expect(usesPaletteKeys('docked')).toBe(false);
    for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'a', 'Tab']) {
      expect(panelKey('docked', { key }, false)).toBe('none');
      expect(panelKey('docked', { key }, true)).toBe('none');
    }
  });

  it('closes on Escape only when focus is inside the docked panel', () => {
    expect(panelKey('docked', esc, true)).toBe('close');
    expect(panelKey('docked', esc, false)).toBe('none');
  });

  it('focuses the panel input on ⌘K or Ctrl+K while docked, wherever focus is, and never closes', () => {
    for (const inPanel of [true, false]) {
      expect(panelKey('docked', cmdK, inPanel)).toBe('focus_input');
      expect(panelKey('docked', ctrlK, inPanel)).toBe('focus_input');
    }
  });

  it('treats a bare K as an ordinary key', () => {
    expect(panelKey('docked', { key: 'k' }, true)).toBe('none');
  });
});

describe('a link in an answer', () => {
  it('keeps the docked panel and its thread, and closes the palette box', () => {
    expect(navigateEffect('docked')).toBe('keep');
    expect(navigateEffect('box')).toBe('close');
    expect(navigateEffect('search')).toBe('close');
  });
});

describe('focus after a close', () => {
  it('goes back to the opener while it is in the document', () => {
    expect(focusAfterClose(true)).toBe('opener');
  });

  it('goes to the sidebar field once the opener has left the document', () => {
    expect(focusAfterClose(false)).toBe('sidebar_field');
  });
});

describe('every mode is covered', () => {
  it('answers each rule for each mode', () => {
    for (const mode of MODES) {
      expect(typeof pageInert(mode)).toBe('boolean');
      expect(['keep', 'close']).toContain(navigateEffect(mode));
    }
  });
});
