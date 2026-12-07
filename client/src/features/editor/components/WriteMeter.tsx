import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { meterHeights } from '../logic/liveWork';
import type { LaneTone } from '../logic/lanes';
import { laneClasses } from './LaneBadge';

/**
 * How a meter reads: `live` draws the lane colour; `frozen` the feed dropped, so the last bars turn
 * grey; `flat` nothing has changed in any worktree, so ten 2px ticks; `skeleton` the feed has not
 * answered, a static block that never claims "nothing written".
 */
export type MeterMode = 'live' | 'frozen' | 'flat' | 'skeleton';

const BARS = 10;

/**
 * A worktree's file writes per minute over the last ten minutes, ten 4px bars, oldest first
 * (ui-standards "Editor"). Bars with no writes are 2px ticks, never absent.
 */
export const WriteMeter = ({
  mode,
  tone,
  writesPerMinute,
}: {
  readonly mode: MeterMode;
  readonly tone: LaneTone;
  readonly writesPerMinute: ReadonlyArray<number>;
}): ReactElement => {
  if (mode === 'skeleton') {
    return (
      <span
        role="img"
        aria-label="Loading file writes"
        className="h-[18px] w-[58px] flex-none bg-surface-3"
      />
    );
  }
  const heights =
    mode === 'flat' ? Array.from({ length: BARS }, () => 2) : meterHeights(writesPerMinute);
  const label =
    mode === 'flat' || writesPerMinute.every((writes) => writes === 0)
      ? 'No file writes in the last 10 minutes'
      : `File writes per minute, last 10 minutes: ${writesPerMinute.join(', ')}`;
  return (
    <span
      role="img"
      aria-label={mode === 'frozen' ? `${label} (as of the last update)` : label}
      className="inline-flex h-[18px] flex-none items-end gap-0.5"
    >
      {heights.map((height, index) => {
        const writes = writesPerMinute[writesPerMinute.length - BARS + index] ?? 0;
        return (
          <i
            // the bars are a fixed row of ten minutes, oldest first, so the position is the identity
            // eslint-disable-next-line react/no-array-index-key
            key={index}
            style={{ height }}
            className={cx(
              'block w-1',
              mode === 'live' && writes > 0 ? laneClasses[tone].bar : 'bg-surface-3',
              mode !== 'live' && mode !== 'flat' && writes > 0 && 'bg-control-edge',
              mode === 'flat' && 'bg-control-edge',
            )}
          />
        );
      })}
    </span>
  );
};
