/** Widening to the sidebar width closes the drawer; narrowing again must not find it still open. */
export function drawerAfterWidthChange(opened: boolean, wide: boolean): boolean {
  return wide ? false : opened;
}
