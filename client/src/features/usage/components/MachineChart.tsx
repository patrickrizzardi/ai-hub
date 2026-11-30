import type { KeyboardEvent, MouseEvent, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { HistoryStack } from '../logic/machineHistory';
import {
  axisLabel,
  axisTicks,
  formatAxisValue,
  formatChartValue,
  formatDayClock,
  formatClock,
  gapRuns,
  readRuns,
  bucketAt,
  stepBucket,
} from '../logic/machineHistory';

/*
 * The history chart (the approved frame of card #1473): the project's sessions and services stacked
 * as areas over a day, a dashed red line for the whole machine and a dotted one for its capacity.
 * A bucket in which the hub took no reading is a band labelled "No samples" and the areas stop
 * there; no line joins across it. A transparent slider over the plot moves the minute the readout
 * shows: the pointer hovers it, the arrow keys step it (Shift, ten minutes; Home and End the first
 * and last reading) and a click or Enter pins it. The chart itself is one image for a screen
 * reader; its numbers are in the hour-by-hour table after it.
 */

/** A gap shorter than this is a band with no words: a hub restart, not a day the hub was down. */
const LABELLED_GAP_MS = 15 * 60 * 1000;

const MARGIN = { left: 40, right: 10, top: 10, bottom: 26 } as const;

/** The viewBox: wide for a desktop column, narrower and taller on a phone so the type stays readable. */
const sizeOf = (phone: boolean): { readonly width: number; readonly height: number } =>
  phone ? { width: 380, height: 240 } : { width: 860, height: 300 };

export const MachineChart = ({
  stack,
  label,
  timeZone,
  phone,
  shown,
  pinned,
  onMove,
  onPin,
  onLeave,
  onEscape,
}: {
  readonly stack: HistoryStack;
  /** The image's name: "ai-hub memory today, stacked by session and service". */
  readonly label: string;
  readonly timeZone: string;
  readonly phone: boolean;
  /** The bucket the readout shows. */
  readonly shown: number;
  readonly pinned: boolean;
  readonly onMove: (index: number) => void;
  readonly onPin: (index: number) => void;
  readonly onLeave: () => void;
  readonly onEscape: () => void;
}): ReactElement => {
  const { width, height } = sizeOf(phone);
  const plotWidth = width - MARGIN.left - MARGIN.right;
  const plotHeight = height - MARGIN.top - MARGIN.bottom;
  const span = Math.max(1, stack.toMs - stack.fromMs);
  const x = (timeMs: number): number =>
    MARGIN.left + (plotWidth * (Math.min(timeMs, stack.toMs) - stack.fromMs)) / span;
  const y = (value: number): number =>
    MARGIN.top + plotHeight * (1 - Math.min(value, stack.axisMax) / stack.axisMax);
  const point = (timeMs: number, value: number): string =>
    `${x(timeMs).toFixed(1)},${y(value).toFixed(1)}`;

  const indexAt = (event: MouseEvent<HTMLDivElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    const inView = ((event.clientX - box.left) / Math.max(1, box.width)) * width;
    const timeMs = stack.fromMs + ((inView - MARGIN.left) / plotWidth) * span;
    return bucketAt(stack, timeMs);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const first = stack.gaps.findIndex((gap) => !gap);
    const last = stack.gaps.lastIndexOf(false);
    const jump = event.shiftKey ? 10 : 1;
    const moves: Record<string, number | undefined> = {
      ArrowLeft: stepBucket(stack, shown, -jump),
      ArrowRight: stepBucket(stack, shown, jump),
      Home: first < 0 ? undefined : first,
      End: last < 0 ? undefined : last,
    };
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPin(shown);
      return;
    }
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      onMove(target);
    }
  };

  const ticks = Array.from(
    { length: Math.round(stack.axisMax / stack.tickStep) + 1 },
    (_, step) => step * stack.tickStep,
  );
  // the cumulative height of the stack under each group, per bucket
  const below: Array<Array<number>> = [];
  stack.groups.forEach((group, groupIndex) => {
    const base = groupIndex === 0 ? undefined : below[groupIndex - 1];
    below.push(stack.times.map((_, index) => (base?.[index] ?? 0) + (group.values[index] ?? 0)));
  });
  const runs = readRuns(stack);
  const shownTime = stack.times[shown];
  const shownValue = stack.machine[shown] ?? stack.totals[shown] ?? null;
  const spanText = `${stack.unit === 'GB' ? 'memory' : 'CPU'}`;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        role="img"
        aria-label={`${label}; the hour-by-hour table follows`}
        className="block"
      >
        {ticks.map((value) => (
          <g key={value}>
            <line
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={y(value)}
              y2={y(value)}
              className="stroke-line"
            />
            <text
              x={MARGIN.left - 6}
              y={y(value) + 4}
              textAnchor="end"
              className="fill-dim font-mono text-[10.5px]"
            >
              {formatAxisValue(stack, value)}
            </text>
          </g>
        ))}
        {axisTicks(stack, timeZone).map((index) => (
          <text
            key={index}
            x={x(stack.times[index] ?? stack.fromMs)}
            y={height - 8}
            textAnchor="middle"
            className="fill-dim font-mono text-[10.5px]"
          >
            {axisLabel(stack, stack.times[index] ?? stack.fromMs, timeZone)}
          </text>
        ))}
        {gapRuns(stack).map((run) => {
          const from = x(stack.times[run.first] ?? stack.fromMs);
          const to = x((stack.times[run.last] ?? stack.toMs) + stack.stepMs);
          return (
            <g key={run.first}>
              <rect
                x={from}
                y={MARGIN.top}
                width={Math.max(0, to - from)}
                height={plotHeight}
                className="fill-fg/[0.04]"
              />
              {(run.last - run.first + 1) * stack.stepMs >= LABELLED_GAP_MS ? (
                <text
                  x={(from + to) / 2}
                  y={MARGIN.top + 24}
                  textAnchor="middle"
                  className="fill-dim text-[10px]"
                >
                  No samples
                </text>
              ) : null}
            </g>
          );
        })}
        {stack.groups.map((group, groupIndex) =>
          runs.map((run) => {
            const indexes = Array.from(
              { length: run.last - run.first + 1 },
              (_, offset) => run.first + offset,
            );
            const closing = (stack.times[run.last] ?? stack.toMs) + stack.stepMs;
            const top = [
              ...indexes.map((index) =>
                point(stack.times[index] ?? 0, below[groupIndex]?.[index] ?? 0),
              ),
              point(closing, below[groupIndex]?.[run.last] ?? 0),
            ];
            const bottom = [
              ...indexes.map((index) =>
                point(stack.times[index] ?? 0, below[groupIndex - 1]?.[index] ?? 0),
              ),
              point(closing, below[groupIndex - 1]?.[run.last] ?? 0),
            ].reverse();
            return (
              <path
                key={`${group.key}-${run.first}`}
                d={`M${top.join('L')}L${bottom.join('L')}Z`}
                fillOpacity={0.55}
                strokeWidth={1}
                className={group.look.area}
              />
            );
          }),
        )}
        {linePaths(stack, x, y).map((path) => (
          <path
            key={path}
            d={path}
            fill="none"
            strokeWidth={1.5}
            strokeDasharray="4 3"
            className="stroke-crit"
          />
        ))}
        {stack.capacity === null ? null : (
          <g>
            <line
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={y(stack.capacity)}
              y2={y(stack.capacity)}
              strokeDasharray="2 3"
              className="stroke-dim"
            />
            <text
              x={width - MARGIN.right}
              y={y(stack.capacity) - 4}
              textAnchor="end"
              className="fill-dim text-[10.5px]"
            >
              {`${formatChartValue(stack, stack.capacity)} machine`}
            </text>
          </g>
        )}
        {shownTime === undefined ? null : (
          <g>
            <line
              x1={x(shownTime)}
              x2={x(shownTime)}
              y1={MARGIN.top}
              y2={height - MARGIN.bottom}
              strokeWidth={1}
              className="stroke-fg"
            />
            {shownValue === null ? null : (
              <circle cx={x(shownTime)} cy={y(shownValue)} r={3.5} className="fill-crit" />
            )}
          </g>
        )}
      </svg>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Minute shown in the readout"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, stack.times.length - 1)}
        aria-valuenow={Math.max(0, shown)}
        aria-valuetext={
          shownTime === undefined
            ? 'No readings'
            : `${stack.toMs - stack.fromMs > 2 * 24 * 3600 * 1000 ? formatDayClock(shownTime, timeZone) : formatClock(shownTime, timeZone)}, ${spanText}${pinned ? ', pinned' : ''}`
        }
        onPointerMove={(event) => {
          if (!pinned) {
            onMove(indexAt(event));
          }
        }}
        onPointerLeave={onLeave}
        onClick={(event) => onPin(indexAt(event))}
        onKeyDown={onKeyDown}
        className={cx(
          'absolute inset-0 cursor-crosshair outline-none',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc',
        )}
      />
    </div>
  );
};

/** The machine line as path strings, one per run of buckets that have a machine figure (a null breaks the line). */
const linePaths = (
  stack: HistoryStack,
  x: (timeMs: number) => number,
  y: (value: number) => number,
): Array<string> => {
  const paths: Array<string> = [];
  let current: Array<string> = [];
  stack.times.forEach((timeMs, index) => {
    const value = stack.machine[index];
    if (value === null || value === undefined) {
      if (current.length > 0) {
        paths.push(`M${current.join('L')}`);
        current = [];
      }
      return;
    }
    current.push(`${x(timeMs).toFixed(1)},${y(value).toFixed(1)}`);
  });
  if (current.length > 0) {
    paths.push(`M${current.join('L')}`);
  }
  return paths;
};
