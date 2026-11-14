/** Leaving the drawer's widths (to the sidebar, or down to the phone bar) closes it; coming back must not find it still open. */
export function drawerAfterWidthChange(opened: boolean, away: boolean): boolean {
  return away ? false : opened;
}
