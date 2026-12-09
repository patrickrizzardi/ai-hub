import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

export const ALL_PULLS_ROUTE_WORD = 'pulls';

export const ALL_PULLS_PATH = `/projects/${ALL_PULLS_ROUTE_WORD}`;

interface PinnedAllPullsProps {
  readonly selected: boolean;
  readonly openCount: number | null;
  readonly loading: boolean;
}

export const PinnedAllPulls = ({
  selected,
  openCount,
  loading,
}: PinnedAllPullsProps): ReactElement => (
  <div className="mx-2 grid border-b border-line-solid pt-0.5 pb-2">
    <Link
      to={ALL_PULLS_PATH}
      aria-current={selected ? 'page' : undefined}
      className={cx(
        'flex min-h-9 items-center gap-2 rounded-control px-3 py-2 text-row font-medium text-fg no-underline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-acc max-sm:min-h-11',
        selected
          ? 'rounded-l-none bg-hover shadow-[inset_2px_0_0_var(--color-acc)]'
          : 'hover:bg-surface-2',
      )}
    >
      <Icon name="branch" size={14} className="text-dim" />
      <span className="min-w-0 flex-1 truncate">All pull requests</span>
      {openCount === null ? null : (
        <span className="font-mono text-micro font-normal text-dim">
          {openCount}
          {loading ? '' : ' open'}
        </span>
      )}
      {loading ? <Spinner size={10} label="Reading pull requests" /> : null}
    </Link>
  </div>
);
