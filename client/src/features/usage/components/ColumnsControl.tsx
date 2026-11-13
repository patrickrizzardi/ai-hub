import * as RadixPopover from '@radix-ui/react-popover';
import type { ReactElement } from 'react';
import { useId } from 'react';

import { Checkbox } from '@/components/ui/Checkbox';
import { cx } from '@/lib/cx';

import type { ColumnChoice, ColumnMeta } from '../logic/tableColumns';
import {
  checkName,
  columnShown,
  menuRows,
  optionalColumns,
  shownCount,
  statHeads,
  stats,
} from '../logic/tableColumns';

/*
 * The Columns control (docs/mockups/usage.html, `colsControl`): a button saying how many of a
 * table's figures it shows, opening a menu of checkboxes. A figure that comes as a total, an
 * average, a median and a 95th percentile has its variants on one row; a figure with no variants has
 * a row of its own; a figure's whole cell is the hit area. "Back to the defaults" clears the choice.
 * The menu opens in place, not at the end of the page, so Tab walks its checkboxes and then on to
 * the table; Escape closes it. On a phone the rows and the reset button are 40px high.
 */

const grid = 'grid grid-cols-[minmax(0,1fr)_repeat(4,50px)] items-center gap-0.5';

const Cell = ({
  column,
  choice,
  onChange,
  className,
}: {
  readonly column: ColumnMeta;
  readonly choice: ColumnChoice;
  readonly onChange: (choice: ColumnChoice) => void;
  readonly className?: string;
}): ReactElement => (
  <label
    className={cx(
      'grid h-[30px] cursor-pointer place-items-center rounded-control hover:bg-surface-2 max-[700px]:h-10',
      className,
    )}
  >
    <Checkbox
      aria-label={checkName(column)}
      checked={columnShown(choice, column)}
      onCheckedChange={(on) => onChange({ ...choice, [column.key]: on })}
    />
  </label>
);

interface ColumnsControlProps {
  /** Every column of the table, the name column first (it is always shown and not offered). */
  readonly columns: ReadonlyArray<ColumnMeta>;
  readonly choice: ColumnChoice;
  readonly onChange: (choice: ColumnChoice) => void;
  readonly className?: string;
}

export const ColumnsControl = ({
  columns,
  choice,
  onChange,
  className,
}: ColumnsControlProps): ReactElement => {
  const menuId = useId();
  const { shown, of } = shownCount(columns, choice);
  return (
    <RadixPopover.Root>
      <RadixPopover.Trigger
        aria-controls={menuId}
        className={cx(
          'inline-flex cursor-pointer items-center gap-1.5 rounded-control border-0 bg-bg px-2.5 py-1.5 text-label leading-none font-medium text-dim ring-1 ring-line ring-inset hover:text-fg aria-expanded:text-fg max-[700px]:min-h-10',
          className,
        )}
      >
        Columns
        <em className="font-mono text-micro text-faint not-italic">
          {shown} of {of}
        </em>
      </RadixPopover.Trigger>
      <RadixPopover.Content
        id={menuId}
        role="group"
        aria-label="Columns to show"
        align="end"
        sideOffset={6}
        className="z-30 grid max-h-[380px] w-[360px] max-w-[calc(100vw-32px)] gap-0.5 overflow-auto rounded-control bg-surface px-3 pt-2 pb-2.5 shadow-[0_10px_30px_rgb(0_0_0/0.55)] ring-1 ring-line-solid"
      >
        <div
          aria-hidden="true"
          className={cx(
            grid,
            'min-h-[22px] font-mono text-micro leading-none font-medium tracking-[0.06em] text-faint uppercase',
          )}
        >
          <span>Figure</span>
          {stats.map((stat) => (
            <span key={stat} className="text-center">
              {statHeads[stat]}
            </span>
          ))}
        </div>
        {menuRows(columns).map((row) => (
          <div
            key={row.single?.key ?? `figure-${row.name}`}
            className={cx(grid, 'min-h-[30px] text-label text-dim max-[700px]:min-h-10')}
          >
            <span>{row.name}</span>
            {row.single === null ? (
              stats.map((stat) => {
                const column = row.variants[stat];
                return column === undefined ? (
                  <span key={stat} />
                ) : (
                  <Cell key={stat} column={column} choice={choice} onChange={onChange} />
                );
              })
            ) : (
              <Cell
                column={row.single}
                choice={choice}
                onChange={onChange}
                className="col-start-2"
              />
            )}
          </div>
        ))}
        <div className="mt-1 flex justify-between gap-2.5 border-t border-line pt-2 text-small text-faint">
          <span>Escape closes</span>
          <button
            type="button"
            onClick={() => onChange({})}
            disabled={optionalColumns(columns).every((column) => choice[column.key] === undefined)}
            className="cursor-pointer border-0 bg-transparent p-0 text-small text-acc disabled:cursor-default disabled:opacity-40 max-[700px]:min-h-10 max-[700px]:px-1"
          >
            Back to the defaults
          </button>
        </div>
      </RadixPopover.Content>
    </RadixPopover.Root>
  );
};
