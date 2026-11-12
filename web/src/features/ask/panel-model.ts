// The ⌘K assistant's container, as pure rules (plan FD-127): where a conversation shows (the palette box or a docked
// 440 px panel), whether the page stays live beside it, what the keys do, what a link does and where focus goes when it
// closes. AskPalette only draws and wires what these return, so each rule is tested in node with no DOM.

import type { PaletteKey } from './model';

/** The viewport width from which a conversation docks. */
export const DOCK_MIN_PX = 1024;
/** The docked panel's width. */
export const PANEL_PX = 440;
/** The media query the palette watches for the width crossing the line. */
export const DOCK_QUERY = `(min-width: ${DOCK_MIN_PX}px)`;

/** search: results in the palette box. box: a conversation inside the palette box. docked: the right-side panel. */
export type PanelMode = 'search' | 'box' | 'docked';

export const isWide = (widthPx: number): boolean => widthPx >= DOCK_MIN_PX;

/**
 * Where the palette shows. Searching always uses the box; once an Ask row is chosen (`asking`) the conversation docks
 * when the viewport is wide and stays in the box otherwise. `asking` does not depend on the width, so a conversation
 * that crosses the line moves with its messages.
 */
export function containerFor(asking: boolean, wide: boolean): PanelMode {
  if (!asking) return 'search';
  return wide ? 'docked' : 'box';
}

/** Search and the box's conversation are modal: the page behind is inert. The docked panel sits beside a live page. */
export function pageInert(mode: PanelMode): boolean {
  return mode !== 'docked';
}

/** Whether the palette's own key handler (arrows, Enter, Escape, ⌘K toggle) owns the keyboard. Docked, it never does. */
export function usesPaletteKeys(mode: PanelMode): boolean {
  return mode !== 'docked';
}

export type PanelAction = 'close' | 'focus_input' | 'none';

/**
 * The docked panel's keys. Escape closes it only with focus inside, so Escape on the page belongs to the page; ⌘K or
 * Ctrl+K focus its input from anywhere (never a second palette, never a close). Search and the box are the palette
 * handler's (`stepPalette`), so they return none here.
 */
export function panelKey(mode: PanelMode, ev: PaletteKey, focusInPanel: boolean): PanelAction {
  if (mode !== 'docked') return 'none';
  if (ev.key.toLowerCase() === 'k' && (ev.metaKey === true || ev.ctrlKey === true)) return 'focus_input';
  if (ev.key === 'Escape' && focusInPanel) return 'close';
  return 'none';
}

/** A cite or a link in an answer: the docked panel stays beside the new page; the palette box closes, as built. */
export function navigateEffect(mode: PanelMode): 'keep' | 'close' {
  return mode === 'docked' ? 'keep' : 'close';
}

/** After a close: the opener while it is still in the document, else the sidebar's "Ask AI or search" field. */
export function focusAfterClose(openerInDocument: boolean): 'opener' | 'sidebar_field' {
  return openerInDocument ? 'opener' : 'sidebar_field';
}
