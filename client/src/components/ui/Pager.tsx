import type { ReactElement } from 'react';

import { Icon } from './Icon';

interface PagerProps {
  readonly firstShown: number;
  readonly lastShown: number;
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly onPageChange: (page: number) => void;
  readonly noun: string;
}

const stepButton =
  'grid size-7 place-items-center rounded-control border-0 bg-surface-2 text-fg ring-1 ring-line-strong ring-inset hover:bg-hover disabled:cursor-not-allowed disabled:bg-transparent disabled:text-control-edge disabled:hover:bg-transparent max-sm:size-11';

export const Pager = ({
  firstShown,
  lastShown,
  total,
  page,
  pageCount,
  onPageChange,
  noun,
}: PagerProps): ReactElement => (
  <nav aria-label={`${noun} pages`} className="flex items-center justify-between gap-2.5">
    <span className="font-mono text-small text-dim">
      {firstShown}–{lastShown} of {total}
    </span>
    <span className="flex gap-1">
      <button
        type="button"
        aria-label="Previous page"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
        className={stepButton}
      >
        <Icon name="left" size={14} />
      </button>
      <button
        type="button"
        aria-label="Next page"
        disabled={page >= pageCount}
        onClick={() => onPageChange(page + 1)}
        className={stepButton}
      >
        <Icon name="chevron" size={14} />
      </button>
    </span>
  </nav>
);
