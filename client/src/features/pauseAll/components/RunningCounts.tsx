import type { ReactElement, ReactNode } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { BarCounts } from '../logic/pauseView';
import type { Capacity, Copy } from '../logic/runningCopy';
import {
  agentsCopyOf,
  leadsCopyOf,
  pausedCopyOf,
  stoppedCopyOf,
  totalCopyOf,
  waitingCopyOf,
} from '../logic/runningCopy';
import { CapacityMeter } from './CapacityMeter';

const tipOf = ({ lead, rest }: Copy): ReactNode => (
  <>
    <b className="font-semibold">{lead}</b> {rest}
  </>
);

const countButton =
  'relative -mx-1 cursor-default items-center gap-1.5 rounded-control px-1 font-mono text-meta whitespace-nowrap text-dim hover:bg-hover';

const Figure = ({
  children,
  warn = false,
}: {
  readonly children: ReactNode;
  readonly warn?: boolean;
}): ReactElement => (
  <span className={cx('font-medium tabular-nums', warn ? 'text-warn' : 'text-fg')}>{children}</span>
);

const Divider = ({ foldsBelow }: { readonly foldsBelow: 'phone' | 'wide' }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'h-3.5 w-px flex-none bg-line-strong',
      foldsBelow === 'phone' ? '@max-[640px]:hidden' : '@max-[860px]:hidden',
    )}
  />
);

const CountButton = ({
  copy,
  className,
  children,
}: {
  readonly copy: Copy;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <Tooltip content={tipOf(copy)} align="start">
    <button type="button" className={cx(countButton, 'inline-flex h-6', className)}>
      {children}
    </button>
  </Tooltip>
);

const Square = ({ tone }: { readonly tone: 'lead' | 'agent' }): ReactElement => (
  <i
    aria-hidden="true"
    className={cx('size-2 flex-none rounded-[1px]', tone === 'lead' ? 'bg-acc' : 'bg-acc-deep')}
  />
);

const Total = ({
  counts,
  capacity,
  sheetOpen,
  onOpenSheet,
}: {
  readonly counts: BarCounts;
  readonly capacity: Capacity;
  readonly sheetOpen: boolean;
  readonly onOpenSheet: () => void;
}): ReactElement => {
  const { state, limit, over } = capacity;
  const hot = state === 'full' || state === 'over';
  return (
    <>
      <CountButton copy={totalCopyOf(counts.running, capacity)} className="@max-[640px]:hidden">
        {state === 'nothing' ? (
          <span>
            Nothing running · up to <Figure>{limit}</Figure> at once
          </span>
        ) : (
          <>
            <span>
              <Figure>{counts.running}</Figure> of <Figure>{limit}</Figure> running
            </span>
            <CapacityMeter counts={counts} limit={limit} />
            {state === 'full' ? (
              <span className="font-sans text-meta font-semibold text-warn">full</span>
            ) : null}
            {state === 'over' ? (
              <span className="inline-flex h-[18px] items-center rounded-[2px] border border-warn-edge bg-warn-soft px-[5px] font-sans text-meta font-semibold text-warn">
                {over} over
              </span>
            ) : null}
          </>
        )}
      </CountButton>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        aria-label={`Running now: ${counts.running} of ${limit}`}
        onClick={onOpenSheet}
        className={cx(
          countButton,
          'hidden h-8 items-center aria-expanded:bg-hover @max-[640px]:inline-flex',
        )}
      >
        <span>
          <Figure warn={hot}>{counts.running}</Figure>/<Figure>{limit}</Figure>
        </span>
      </button>
    </>
  );
};

export const RunningCounts = ({
  counts,
  capacity,
  sheetOpen,
  onOpenSheet,
}: {
  readonly counts: BarCounts;
  readonly capacity: Capacity;
  readonly sheetOpen: boolean;
  readonly onOpenSheet: () => void;
}): ReactElement => (
  <div className="flex min-w-0 flex-1 items-center gap-2.5 whitespace-nowrap max-sm:flex-[1_0_auto]">
    <Total counts={counts} capacity={capacity} sheetOpen={sheetOpen} onOpenSheet={onOpenSheet} />
    {capacity.state === 'nothing' ? null : (
      <>
        <Divider foldsBelow="phone" />
        <span className="inline-flex items-center gap-3 @max-[640px]:hidden">
          <CountButton copy={leadsCopyOf(counts.leads)}>
            <Square tone="lead" />
            <span>
              <Figure>{counts.leads}</Figure> {counts.leads === 1 ? 'lead' : 'leads'}
            </span>
          </CountButton>
          <CountButton copy={agentsCopyOf(counts.agents)}>
            <Square tone="agent" />
            <span>
              <Figure>{counts.agents}</Figure> {counts.agents === 1 ? 'agent' : 'agents'}
            </span>
          </CountButton>
        </span>
      </>
    )}
    <Divider foldsBelow="wide" />
    <span className="inline-flex items-center gap-2.5 @max-[860px]:hidden">
      <CountButton copy={pausedCopyOf(counts.paused)}>
        <Figure>{counts.paused}</Figure> paused
      </CountButton>
      {counts.stopped === 0 ? null : (
        <CountButton copy={stoppedCopyOf(counts.stopped)}>
          <Figure>{counts.stopped}</Figure> stopped
        </CountButton>
      )}
      <CountButton copy={waitingCopyOf(counts.waiting)}>
        <Figure>{counts.waiting}</Figure> waiting
      </CountButton>
    </span>
  </div>
);
