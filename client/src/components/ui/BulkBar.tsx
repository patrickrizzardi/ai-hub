import type { ReactElement, ReactNode } from 'react';

import { Checkbox } from './Checkbox';
import { Tooltip } from './Tooltip';

interface BulkBarProps {
  readonly selected: number;
  readonly total: number;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  /** Changes staged on the selection and not yet saved. */
  readonly staged?: number;
  readonly notShown?: number;
  readonly notShownTip?: string;
  readonly 'aria-label'?: string;
  readonly selectAllLabel?: string;
  readonly selectAllTip?: string;
  readonly boxLabel?: string;
  readonly disabled?: boolean;
  readonly children?: ReactNode;
}

/**
 * The bar over a list in multi-select: its box ticks all or none (half-ticked for some), then
 * "3 selected", the staged count, and Select all and Clear.
 */
export const BulkBar = ({
  selected,
  total,
  onSelectAll,
  onClear,
  staged = 0,
  notShown = 0,
  notShownTip,
  selectAllLabel = 'Select all',
  selectAllTip,
  boxLabel = 'Select all',
  disabled = false,
  children,
  ...rest
}: BulkBarProps): ReactElement => {
  const all = total > 0 && selected - notShown === total;
  const selectAll = (
    <button
      type="button"
      onClick={onSelectAll}
      disabled={all || disabled}
      className="min-h-6 border-0 bg-transparent p-0 text-dim hover:text-fg disabled:opacity-40"
    >
      {selectAllLabel}
    </button>
  );
  return (
    <div
      {...(rest['aria-label'] === undefined
        ? {}
        : { role: 'group', 'aria-label': rest['aria-label'] })}
      className="mx-2 mb-1.5 grid flex-none gap-2 rounded-control bg-acc-soft px-3 py-2 text-ui leading-none font-medium whitespace-nowrap text-acc"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <Checkbox
          checked={selected === 0 ? false : all || 'indeterminate'}
          onCheckedChange={(tick) => (tick && !all ? onSelectAll() : onClear())}
          aria-label={all ? 'Clear the selection' : boxLabel}
          disabled={disabled}
        />
        <span>{selected} selected</span>
        {notShown > 0 ? (
          <Tooltip
            content={notShownTip ?? `${notShown} selected, not shown by the filter or search.`}
          >
            <span tabIndex={0} className="font-normal text-dim">
              · {notShown} not shown
            </span>
          </Tooltip>
        ) : null}
        {staged > 0 ? (
          <Tooltip content="Changes staged on the selection. Nothing is written until Review and save.">
            <span
              tabIndex={0}
              className="rounded-chip bg-acc-soft px-1.5 py-0.5 font-mono text-micro"
            >
              {staged} staged
            </span>
          </Tooltip>
        ) : null}
        <span className="ml-auto flex gap-3">
          {selectAllTip === undefined ? (
            selectAll
          ) : (
            <Tooltip content={selectAllTip}>{selectAll}</Tooltip>
          )}
          <button
            type="button"
            onClick={onClear}
            disabled={selected === 0 || disabled}
            className="min-h-6 border-0 bg-transparent p-0 text-dim hover:text-fg disabled:opacity-40"
          >
            Clear
          </button>
        </span>
      </div>
      {children}
    </div>
  );
};

/** How many of the selection have an item today: "2 of 3", in a bulk list's count column. */
export const BulkCount = ({
  have,
  total,
}: {
  readonly have: number;
  readonly total: number;
}): ReactElement => (
  <Tooltip content="How many of the selected agents have it today">
    <span tabIndex={0} className="text-right font-mono text-small leading-none text-faint">
      {have} of {total}
    </span>
  </Tooltip>
);
