import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';
import type { SortKind, SortState } from '@/lib/sort';
import { nextSort } from '@/lib/sort';

import { Tooltip } from './Tooltip';

const ariaSortNames = { asc: 'ascending', desc: 'descending' } as const;
const arrows = { asc: '↑', desc: '↓' } as const;

interface SortableTableHeaderProps {
  readonly label: string;
  /** Names this column in `sort`. */
  readonly sortKey: string;
  /** Number columns start high to low, text columns A to Z. */
  readonly kind: SortKind;
  /** The list's current ordering, or null while it is unsorted. */
  readonly sort: SortState | null;
  readonly onSortChange: (next: SortState) => void;
  readonly align?: 'start' | 'end';
  /**
   * `div` (the default) is a header cell of a list laid out as a grid; `th` is the header cell of a
   * real table, which takes the column header role itself.
   */
  readonly as?: 'div' | 'th';
  /** What the column counts, for a header that could be read two ways. */
  readonly tip?: string;
  /** Classes for the cell itself, such as a table's padding and fill. */
  readonly className?: string;
}

/**
 * A column header that sorts: click to order by it, click again to reverse. An arrow marks the
 * active column and its direction; the others show a faint two-way arrow on hover.
 */
export const SortableTableHeader = ({
  label,
  sortKey,
  kind,
  sort,
  onSortChange,
  align = 'start',
  as = 'div',
  tip,
  className,
}: SortableTableHeaderProps): ReactElement => {
  const current = sort?.key === sortKey ? sort : null;
  const active = current !== null;
  const ariaSort = current === null ? 'none' : ariaSortNames[current.direction];
  const arrow = current === null ? '↕' : arrows[current.direction];
  // in a table the header row is dim, as the table's own heading text is
  const idle = as === 'th' ? 'text-dim hover:text-fg' : 'text-faint hover:text-fg';
  const button = (
    <button
      type="button"
      onClick={() => onSortChange(nextSort(sort, sortKey, kind))}
      className={cx(
        'group inline-flex cursor-pointer items-center gap-[5px] border-0 bg-transparent p-0 font-[inherit] text-[length:inherit] select-none',
        active ? 'text-fg' : idle,
        align === 'end' && 'w-full justify-end',
      )}
    >
      {label}
      <i
        aria-hidden="true"
        className={cx(
          'text-micro not-italic',
          active ? 'text-acc opacity-100' : 'text-faint opacity-0 group-hover:opacity-100',
        )}
      >
        {arrow}
      </i>
    </button>
  );
  const content = tip === undefined ? button : <Tooltip content={tip}>{button}</Tooltip>;
  const placed = cx(align === 'end' && 'text-right', className);
  return as === 'th' ? (
    <th scope="col" aria-sort={ariaSort} className={placed}>
      {content}
    </th>
  ) : (
    <div role="columnheader" aria-sort={ariaSort} className={placed}>
      {content}
    </div>
  );
};
