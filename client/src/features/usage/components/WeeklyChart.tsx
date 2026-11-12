import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { formatUsageTokens } from '../logic/format';
import type { WeeklyChart as Chart } from '../logic/weekly';
import { spreadLabels, weekHours } from '../logic/weekly';

/*
 * The weekly chart in the header (docs/mockups/usage.html, `.cum`): this week's cumulative use as a
 * filled cyan line, last week's as a grey one, the limit as an amber dash, the line on pace to the
 * reset, a "Now" marker, and the three labels at the right edge. Drawn in a 100 by 100 box that
 * stretches to the space; the text sits outside the SVG so it never stretches with it. The labels
 * have a column of their own as wide as the widest of them (an invisible copy of each sizes it, with
 * the mockup's width as the least), so "Last week 36.2M" in the learning state is not cut where
 * "Last week 8%" fits.
 */

const pace = 'var(--color-acc)';
const hot = 'var(--color-warn)';

const dayNames = (start: string, timeZone: string): Array<string> => {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short' });
  const from = Date.parse(start);
  return Array.from({ length: 7 }, (_, day) =>
    format.format(new Date(from + (day * 24 + 12) * 3_600_000)),
  );
};

interface WeeklyChartProps {
  readonly chart: Chart;
  /** The window's start (UsageSummary.weekly.start), for the day names along the bottom. */
  readonly start: string;
  readonly timeZone: string;
  /** The server's projection in percent, for the pace label; null with none. */
  readonly pacePercent: number | null;
}

export const WeeklyChart = ({
  chart,
  start,
  timeZone,
  pacePercent,
}: WeeklyChartProps): ReactElement => {
  const x = (hour: number): number => (hour / weekHours) * 100;
  const y = (value: number): number => (1 - value / chart.top) * 100;
  const line = (points: ReadonlyArray<readonly [number, number]>): string =>
    points.map(([hour, value]) => `${x(hour).toFixed(2)},${y(value).toFixed(2)}`).join(' ');
  const percent = chart.unit === 'percent';
  const show = (value: number): string =>
    percent ? `${Math.round(value)}%` : formatUsageTokens(value);
  const paceHot = pacePercent !== null && pacePercent >= 80;
  const paceColour = paceHot ? hot : pace;

  const labels: Array<{ key: string; value: number; text: string; colour: string }> = [];
  if (chart.limit !== null) {
    labels.push({ key: 'limit', value: chart.limit, text: 'Limit', colour: hot });
  }
  if (chart.lastWeek !== null) {
    labels.push({
      key: 'last',
      value: chart.lastWeek,
      text: `Last week ${show(chart.lastWeek)}`,
      colour: 'var(--color-dim)',
    });
  }
  if (chart.pace !== null && pacePercent !== null) {
    labels.push({
      key: 'pace',
      value: chart.pace,
      text: `On pace ${Math.round(pacePercent)}%`,
      colour: paceColour,
    });
  }
  // at least 13 points of the mockup's 110 apart, so no label overlaps the next
  const placed = spreadLabels(labels, (chart.top * 13) / 110);

  const summary = [
    chart.now === null ? 'Nothing used this week yet' : `This week so far ${show(chart.now[1])}`,
    pacePercent === null ? null : `on pace for ${Math.round(pacePercent)}% at reset`,
    chart.lastWeek === null ? null : `last week ended at ${show(chart.lastWeek)}`,
  ]
    .filter((part) => part !== null)
    .join(', ');

  return (
    <div
      role="img"
      aria-label={percent ? `${summary}, of the weekly limit` : `${summary} tokens`}
      className="mt-3.5 mb-[18px] ml-[30px] flex h-[104px] gap-2.5 max-[700px]:mt-4 max-[700px]:ml-7"
    >
      <div className="relative min-w-0 flex-1">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute inset-0 size-full overflow-visible"
        >
          {chart.ticks.slice(0, 2).map((tick) => (
            <line
              key={tick}
              x1="0"
              x2="100"
              y1={y(tick)}
              y2={y(tick)}
              stroke="var(--color-line)"
              vectorEffect="non-scaling-stroke"
              {...(tick === 0 ? {} : { strokeDasharray: '2 4' })}
            />
          ))}
          {chart.now === null ? null : (
            <polygon
              points={`${line(chart.current)} ${x(chart.now[0])},${y(0)} 0,${y(0)}`}
              fill="var(--color-acc)"
              fillOpacity={0.1}
            />
          )}
          {chart.limit === null ? null : (
            <line
              x1="0"
              x2="100"
              y1={y(chart.limit)}
              y2={y(chart.limit)}
              stroke={hot}
              strokeWidth={1.25}
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <polyline
            points={line(chart.previous)}
            fill="none"
            stroke="var(--color-dim)"
            strokeWidth={1.25}
            vectorEffect="non-scaling-stroke"
          />
          {chart.now === null || chart.pace === null ? null : (
            <polyline
              points={line([chart.now, [weekHours, chart.pace]])}
              fill="none"
              stroke={paceColour}
              strokeWidth={1.75}
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <polyline
            points={line(chart.current)}
            fill="none"
            stroke="var(--color-acc)"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          {chart.now === null ? null : (
            <line
              x1={x(chart.now[0])}
              x2={x(chart.now[0])}
              y1="0"
              y2="100"
              stroke="var(--color-faint)"
              strokeDasharray="2 3"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {chart.ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute -left-[30px] w-6 -translate-y-1/2 text-right font-mono text-[10.5px] leading-none text-faint"
            style={{ top: `${y(tick)}%` }}
          >
            {percent ? `${tick}%` : formatUsageTokens(tick)}
          </span>
        ))}
        {dayNames(start, timeZone).map((day, index) => (
          <span
            key={`${day}${index}`}
            aria-hidden="true"
            className="absolute top-[calc(100%+6px)] -translate-x-1/2 font-mono text-[10.5px] leading-none text-faint"
            style={{ left: `${x(12 + index * 24)}%` }}
          >
            {day}
          </span>
        ))}
        {chart.now === null ? null : (
          <>
            <span
              aria-hidden="true"
              className="absolute -top-3.5 -translate-x-1/2 text-[10.5px] leading-none text-dim"
              style={{ left: `${x(chart.now[0])}%` }}
            >
              Now
            </span>
            <span
              aria-hidden="true"
              className="absolute size-2 -translate-1/2 rounded-round bg-acc shadow-[0_0_0_3px_var(--color-region)]"
              style={{ left: `${x(chart.now[0])}%`, top: `${y(chart.now[1])}%` }}
            />
          </>
        )}
      </div>
      <div className="relative min-w-[86px] shrink-0 max-[700px]:min-w-[82px]">
        {labels.map((label) => (
          <span
            key={`size-${label.key}`}
            aria-hidden="true"
            className="invisible block h-0 pl-[11px] text-meta leading-none font-medium whitespace-nowrap max-[700px]:text-micro"
          >
            {label.text}
          </span>
        ))}
        {labels.map((label) => (
          <span
            key={label.key}
            aria-hidden="true"
            className={cx(
              'absolute left-0 flex -translate-y-1/2 items-center gap-[5px] text-meta leading-none font-medium whitespace-nowrap max-[700px]:text-micro',
            )}
            style={{ top: `${y(placed.get(label.key) ?? label.value)}%`, color: label.colour }}
          >
            <i className="size-1.5 rounded-round" style={{ background: label.colour }} />
            {label.text}
          </span>
        ))}
      </div>
    </div>
  );
};
