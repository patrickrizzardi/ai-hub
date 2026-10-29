import type { ReactElement } from 'react';

import { Checkbox } from './Checkbox';
import { Tooltip } from './Tooltip';

interface BulkBarProps {
  readonly selected: number;
  readonly total: number;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  /** Changes staged on the selection and not yet saved. */
  readonly staged?: number;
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
}: BulkBarProps): ReactElement => {
  const all = total > 0 && selected === total;
  return (
    <div className="mx-2 mb-1.5 flex flex-none flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-control bg-acc-soft px-3 py-2 text-ui leading-none font-medium whitespace-nowrap text-acc">
      <Checkbox
        checked={selected === 0 ? false : all || 'indeterminate'}
        onCheckedChange={(tick) => (tick && !all ? onSelectAll() : onClear())}
        aria-label={all ? 'Clear the selection' : 'Select all'}
      />
      <span>{selected} selected</span>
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
        <button
          type="button"
          onClick={onSelectAll}
          disabled={all}
          className="border-0 bg-transparent p-0 text-dim hover:text-fg disabled:opacity-40"
        >
          Select all
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={selected === 0}
          className="border-0 bg-transparent p-0 text-dim hover:text-fg disabled:opacity-40"
        >
          Clear
        </button>
      </span>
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
