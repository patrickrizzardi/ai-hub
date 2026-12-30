import type { ReactElement } from 'react';

import { BulkBar } from '@/components/ui/BulkBar';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { plural } from '@/lib/plural';

import type { BulkSelection } from '../logic/bulkRetire';
import type { BulkPhase } from '../useBulkRetireFlow';

const retireTip = (count: number): string =>
  count === 0
    ? 'Tick the sessions to retire first.'
    : `Moves ${count === 1 ? 'this session' : `these ${count} sessions`} and every agent ${
        count === 1 ? 'it' : 'each'
      } dispatched, at any depth, to Retired and out of All. Sending one a message brings it back.`;

const selectAllTip = (selection: BulkSelection): string => {
  const base = `Ticks the ${plural(selection.eligibleShown.length, 'session')} this filter and search show that can retire`;
  const blocked = selection.blockedShown;
  return blocked === 0
    ? `${base}.`
    : `${base}. ${plural(blocked, 'session has', 'sessions have')} agents running under ${
        blocked === 1 ? 'it' : 'them'
      } and stay${blocked === 1 ? 's' : ''} unticked.`;
};

const retireLabel = (count: number, waiting: boolean): ReactElement | string => {
  if (waiting) {
    return (
      <>
        <Spinner size={14} label="Retiring" className="[&_circle]:stroke-current" />
        Retiring {plural(count, 'session')}…
      </>
    );
  }
  return count === 0 ? 'Retire' : `Retire ${plural(count, 'session')}`;
};

export const SessionBulkBar = ({
  selection,
  phase,
  slow,
  onSelectAll,
  onClear,
  onRetire,
}: {
  readonly selection: BulkSelection;
  readonly phase: BulkPhase;
  readonly slow: boolean;
  readonly onSelectAll: () => void;
  readonly onClear: () => void;
  readonly onRetire: () => void;
}): ReactElement => {
  const count = selection.tickedIds.length;
  const total = selection.eligibleShown.length;
  const unavailable = count === 0 || phase !== 'idle';
  return (
    <BulkBar
      aria-label="Selected sessions"
      selected={count}
      total={total}
      notShown={selection.notShown}
      notShownTip={`${plural(selection.notShown, 'ticked session is', 'ticked sessions are')} not shown by this filter or search. Retire includes ${
        selection.notShown === 1 ? 'it' : 'them'
      }.`}
      selectAllLabel={`Select all ${total}`}
      selectAllTip={selectAllTip(selection)}
      boxLabel={`Select all ${total} shown`}
      disabled={slow}
      onSelectAll={onSelectAll}
      onClear={onClear}
    >
      <Tooltip content={retireTip(count)}>
        <Button
          variant="primary"
          className="w-full max-sm:min-h-10"
          aria-disabled={unavailable}
          onClick={() => {
            if (!unavailable) {
              onRetire();
            }
          }}
        >
          {retireLabel(count, slow && phase === 'retiring')}
        </Button>
      </Tooltip>
    </BulkBar>
  );
};
