/*
 * What every table on the Usage page shares (docs/mockups/usage.html, `table.t`): the cell padding
 * (18px at both ends of a row) and the column header's sticky fill and type.
 */

export const cellSpacing = 'px-2 first:pl-[18px] last:pr-[18px]';

/** A column header; the caller sets `top-*` to sit under the rows of headings above it. */
export const headCell =
  'sticky z-[1] border-b border-line bg-region py-[9px] text-left text-small leading-[1.2] font-medium whitespace-nowrap text-dim';
