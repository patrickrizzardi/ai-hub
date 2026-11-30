import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import { MEMORY_WARN_FRACTION } from '../logic/machine';
import type { HistoryStack, Readout } from '../logic/machineHistory';
import { formatChartValue, formatClock, formatDayClock } from '../logic/machineHistory';

/*
 * The panel beside the history chart (the approved frame of card #1473, `.readout`): what ran at
 * the minute the chart points at and what each part used, the project's total against the machine's,
 * the machine at 80% or more flagged with a warning mark and words, and the other projects then.
 * This answers "what was running when it ran short".
 */

export const MachineReadout = ({
  stack,
  readout,
  timeMs,
  pinned,
  isPeak,
  projectName,
  timeZone,
}: {
  readonly stack: HistoryStack;
  /** Null for a minute with no reading. */
  readonly readout: Readout | null;
  readonly timeMs: number;
  readonly pinned: boolean;
  /** The minute shown is the busiest one, shown while the pointer is off the chart. */
  readonly isPeak: boolean;
  readonly projectName: string;
  readonly timeZone: string;
}): ReactElement => {
  const long = stack.toMs - stack.fromMs > 2 * 24 * 3600 * 1000;
  const clock = long ? formatDayClock(timeMs, timeZone) : formatClock(timeMs, timeZone);
  const { capacity } = stack;
  const machineValue = readout?.machine ?? null;
  const machineShare =
    capacity === null || capacity <= 0 || machineValue === null ? null : machineValue / capacity;
  return (
    <div
      role="group"
      aria-label="What ran at this minute"
      className="grid gap-1.5 rounded-control bg-surface-2 px-3 py-2.5 text-small ring-1 ring-line-strong ring-inset"
    >
      <div className="flex items-baseline justify-between gap-2">
        <b className="font-semibold">
          {clock}
          {pinned ? <span className="ml-1.5 font-normal text-dim">pinned</span> : null}
          {isPeak && !pinned ? <span className="ml-1.5 font-normal text-dim">peak</span> : null}
        </b>
        {machineShare !== null && machineShare >= MEMORY_WARN_FRACTION ? (
          <span className="text-warn">
            <Icon name="warn" size={12} className="mr-1 inline align-[-2px]" />
            {`machine at ${Math.round(machineShare * 100)}%`}
          </span>
        ) : null}
      </div>
      {readout === null ? (
        <div className="text-dim">No samples at this minute: the hub was not running.</div>
      ) : (
        <>
          <div className="text-dim">
            {`${projectName} ${formatChartValue(stack, readout.total)}`}
            {machineValue === null || capacity === null
              ? ''
              : ` · machine ${formatChartValue(stack, machineValue)} of ${formatChartValue(stack, capacity)}`}
          </div>
          {readout.lines.length === 0 ? (
            <div className="text-dim">Nothing of this project was running.</div>
          ) : null}
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {readout.lines.map((line) => (
              <li
                key={line.key}
                className="grid grid-cols-[10px_1fr_auto] items-center gap-[7px] py-0.5"
              >
                <i aria-hidden="true" className={`h-2.5 w-2.5 rounded-[1px] ${line.look.swatch}`} />
                <span className="[overflow-wrap:anywhere]">{line.label}</span>
                <span className="font-mono">{formatChartValue(stack, line.value)}</span>
              </li>
            ))}
          </ul>
          {readout.others.length === 0 ? null : (
            <div className="mt-1.5 border-t border-line pt-1.5 text-dim">
              {`Other projects then: ${readout.others.map((other) => `${other.name} ${formatChartValue(stack, other.value)}`).join(', ')}`}
            </div>
          )}
        </>
      )}
    </div>
  );
};
