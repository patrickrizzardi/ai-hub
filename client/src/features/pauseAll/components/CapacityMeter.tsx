import type { ReactElement } from 'react';

import type { BarCounts } from '../logic/pauseView';
import { meterSharesOf } from '../logic/runningCopy';

export const CapacityMeter = ({
  counts,
  limit,
}: {
  readonly counts: Pick<BarCounts, 'leads' | 'agents' | 'running'>;
  readonly limit: number;
}): ReactElement => {
  const shares = meterSharesOf(counts, limit);
  const over = counts.running > limit;
  return (
    <span
      aria-hidden="true"
      className={`relative flex h-1 w-14 flex-none rounded-[1px] bg-surface-3 @max-[700px]:hidden ${over ? 'mr-[9px]' : ''}`}
    >
      <i className="block h-full bg-acc" style={{ width: `${shares.leads * 100}%` }} />
      <i
        className="block h-full border-l border-rail bg-acc-deep"
        style={{ width: `${shares.agents * 100}%` }}
      />
      <i className="absolute -top-[3px] -right-px h-2.5 w-px bg-dim" />
      {over ? (
        <i className="absolute top-0 left-[calc(100%+3px)] h-1 w-1.5 rounded-[1px] bg-warn" />
      ) : null}
    </span>
  );
};
