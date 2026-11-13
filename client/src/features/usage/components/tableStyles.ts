/*
 * What every table on the Usage page shares (docs/mockups/usage.html, `table.t`): the cell padding
 * (18px at both ends of a row) and the column header's sticky fill and type, and the tint and edge of
 * a group of columns (the Agents lens's reviewers, a tab's "Cache" columns).
 */

export const cellSpacing = 'px-2 first:pl-[18px] last:pr-[18px]';

/** A column header's fill and type, for a table that scrolls sideways inside its own box and so does not stick. */
export const headBase =
  'border-b border-line bg-region py-[9px] text-left text-small leading-[1.2] font-medium whitespace-nowrap text-dim';

/** A column header that sticks; the caller sets `top-*` to sit under the rows of headings above it. */
export const headCell = `sticky z-[1] ${headBase}`;

/** The heading fill of a group of columns, the body cells' tint, and the hairline at the group's left edge. */
export const groupHead = 'bg-acc-rev-head';
export const groupCell = 'bg-acc-rev';
export const groupEdge = 'shadow-[inset_1px_0_0_var(--color-acc-hair)]';
