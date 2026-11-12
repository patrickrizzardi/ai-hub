import type { AgentUsageRow } from '@shared/validation/UsageStats';
import type { ReactElement } from 'react';
import { useLayoutEffect, useRef } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';
import { useElementSize } from '@/lib/useElementSize';

import { formatUsageTokens } from '../logic/format';

/*
 * The reviewers' scatter (docs/mockups/usage.html, `.scat`): tokens per run across, findings per run
 * up, a dot per reviewer sized by its runs, with the two corners named and a short reading beside
 * it. A dot opens the reviewer's detail like its row does.
 */

interface Point {
  readonly row: AgentUsageRow;
  readonly perRun: number;
}

const pointsOf = (rows: ReadonlyArray<AgentUsageRow>): Array<Point> =>
  rows.flatMap((row) =>
    row.reviewer?.perRun === null || row.reviewer?.perRun === undefined || row.tokensPerRun <= 0
      ? []
      : [{ row, perRun: row.reviewer.perRun }],
  );

/** Whether the scatter has anything to draw: a reviewer with finished runs. */
export const hasScatter = (rows: ReadonlyArray<AgentUsageRow>): boolean =>
  pointsOf(rows).length > 0;

const overlaps = (a: DOMRect, b: DOMRect): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Once drawn, each label takes the first spot beside its dot that overlaps no dot, corner name or
 * earlier label (the mockup's declutter), staying inside the plot.
 */
const declutter = (plot: HTMLElement): void => {
  const taken = [...plot.querySelectorAll('[data-dot], [data-corner]')].map((node) =>
    node.getBoundingClientRect(),
  );
  const spots: Array<string> = [];
  for (const dy of [0, -14, 14, -28, 28, 42]) {
    spots.push(
      `translate(10px, calc(-50% + ${dy}px))`,
      `translate(calc(-100% - 10px), calc(-50% + ${dy}px))`,
    );
  }
  const box = plot.getBoundingClientRect();
  for (const label of plot.querySelectorAll<HTMLElement>('[data-label]')) {
    const first = label.dataset['label'] === 'left' ? spots[1] : spots[0];
    for (const spot of [first, ...spots]) {
      label.style.transform = spot ?? '';
      const at = label.getBoundingClientRect();
      const inside = at.left >= box.left - 40 && at.right <= box.right + 10;
      if (inside && !taken.some((rect) => overlaps(at, rect))) {
        break;
      }
    }
    taken.push(label.getBoundingClientRect());
  }
};

interface ReviewerScatterProps {
  readonly rows: ReadonlyArray<AgentUsageRow>;
  readonly rangeLabel: string;
  readonly openId: number | null;
  readonly onOpen: (agentId: number) => void;
}

export const ReviewerScatter = ({
  rows,
  rangeLabel,
  openId,
  onOpen,
}: ReviewerScatterProps): ReactElement | null => {
  const plot = useRef<HTMLDivElement>(null);
  const size = useElementSize(plot);
  const points = pointsOf(rows);
  useLayoutEffect(() => {
    if (plot.current !== null) {
      declutter(plot.current);
    }
  });
  if (points.length === 0) {
    return null;
  }
  let maxX = 0;
  let maxY = 0;
  for (const point of points) {
    maxX = Math.max(maxX, point.row.tokensPerRun);
    maxY = Math.max(maxY, point.perRun);
  }
  maxX = Math.max(1e5, Math.ceil((maxX * 1.15) / 1e5) * 1e5);
  maxY = Math.max(2, 2 * Math.ceil((maxY * 1.2) / 2));
  const x = (value: number): number => (value / maxX) * 100;
  // zero findings sits a little above the axis so its dots and labels clear the tick labels
  const y = (value: number): number => (1 - (value + maxY * 0.06) / (maxY * 1.06)) * 100;
  const yTicks = [0, maxY / 2, maxY];
  const xTicks = [0, maxX / 4, maxX / 2, (maxX * 3) / 4, maxX];
  const perMillion = (point: Point): number => point.perRun / (point.row.tokensPerRun / 1e6);
  const byValue = [...points].sort((a, b) => perMillion(b) - perMillion(a));
  const [best] = byValue;
  const worst = byValue.at(-1);
  const [busiest] = [...points].sort((a, b) => b.row.runs - a.row.runs);
  return (
    <div
      aria-label="Reviewers: tokens per run against findings per run"
      role="group"
      className="grid grid-cols-[minmax(0,1fr)_250px] gap-x-6 border-b border-line px-[18px] pt-1.5 pb-4 max-[700px]:grid-cols-[minmax(0,1fr)] max-[700px]:px-3.5 max-[700px]:pt-1 max-[700px]:pb-3"
    >
      <div
        ref={plot}
        // re-run the declutter when the plot changes size
        data-width={size.width}
        className="relative mt-[22px] mr-2.5 mb-[26px] ml-10 h-[200px] max-[700px]:mr-1.5 max-[700px]:ml-[34px] max-[700px]:h-[190px]"
      >
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute inset-0 size-full overflow-visible"
        >
          {yTicks.map((tick) => (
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
          <line
            x1="0"
            x2="0"
            y1="0"
            y2="100"
            stroke="var(--color-line)"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {yTicks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute -left-10 w-8 -translate-y-1/2 text-right font-mono text-[10.5px] leading-none text-faint"
            style={{ top: `${y(tick)}%` }}
          >
            {tick.toFixed(1)}
          </span>
        ))}
        {xTicks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute top-[calc(100%+6px)] -translate-x-1/2 font-mono text-[10.5px] leading-none text-faint"
            style={{ left: `${x(tick)}%` }}
          >
            {formatUsageTokens(tick)}
          </span>
        ))}
        <span
          aria-hidden="true"
          className="absolute -top-5 left-0 text-meta leading-none whitespace-nowrap text-dim"
        >
          Findings per run
        </span>
        <span
          aria-hidden="true"
          className="absolute top-[calc(100%+18px)] right-0 text-meta leading-none whitespace-nowrap text-dim"
        >
          Tokens per run
        </span>
        <span
          data-corner
          aria-hidden="true"
          className="absolute top-1.5 left-2.5 text-small leading-none font-medium whitespace-nowrap text-faint"
        >
          Cheap, finds a lot
        </span>
        <span
          data-corner
          aria-hidden="true"
          className="absolute right-1 bottom-[24%] text-small leading-none font-medium whitespace-nowrap text-faint"
        >
          Expensive, finds little
        </span>
        {[...points]
          .sort((a, b) => b.row.runs - a.row.runs)
          .map((point) => {
            const { row } = point;
            const diameter = 7 + Math.sqrt(row.runs) * 1.1;
            const left = x(row.tokensPerRun);
            const top = y(point.perRun);
            const tip = `${row.name}: ${formatUsageTokens(row.tokensPerRun)} tokens and ${point.perRun.toFixed(2)} findings per run, over ${row.runs} runs`;
            const on = openId === Number(row.key);
            return [
              <Tooltip key={`dot${row.key}`} content={tip}>
                <button
                  type="button"
                  data-dot
                  aria-label={tip}
                  aria-pressed={on}
                  onClick={() => onOpen(Number(row.key))}
                  className={cx(
                    'absolute -translate-1/2 cursor-pointer rounded-round border-0 bg-acc p-0 hover:opacity-100 hover:shadow-[0_0_0_2px_var(--color-region),0_0_0_3px_var(--color-acc)]',
                    on
                      ? 'opacity-100 shadow-[0_0_0_2px_var(--color-region),0_0_0_3px_var(--color-acc)]'
                      : 'opacity-85',
                  )}
                  style={{ left: `${left}%`, top: `${top}%`, width: diameter, height: diameter }}
                />
              </Tooltip>,
              <span
                key={`label${row.key}`}
                data-label={left > 70 ? 'left' : 'right'}
                aria-hidden="true"
                className="pointer-events-none absolute text-small leading-none font-medium whitespace-nowrap text-fg"
                style={{ left: `${left}%`, top: `${top}%` }}
              >
                {row.name}
              </span>,
            ];
          })}
      </div>
      <div className="grid gap-2.5 self-center text-label leading-normal text-dim max-[700px]:hidden [&_b]:font-medium [&_b]:text-fg">
        <span className="text-ui leading-[1.2] font-medium text-dim">
          Reviewers, {rangeLabel.toLowerCase()}
        </span>
        {/* with one reviewer there is nothing to rank, so the reading names it and its rate */}
        {best !== undefined && points.length === 1 ? (
          <span>
            Only <b>{best.row.name}</b> reviewed here, {perMillion(best).toFixed(1)} findings per
            million tokens.
          </span>
        ) : null}
        {best === undefined || points.length === 1 ? null : (
          <span>
            Most findings for the tokens: <b>{best.row.name}</b>, {Math.round(perMillion(best))} per
            million tokens.
          </span>
        )}
        {worst === undefined || points.length === 1 ? null : (
          <span>
            Fewest: <b>{worst.row.name}</b>, {perMillion(worst).toFixed(1)} per million tokens.
          </span>
        )}
        {busiest === undefined ? null : (
          <span>
            Dot size is runs; <b>{busiest.row.name}</b> ran {busiest.row.runs} times.
          </span>
        )}
      </div>
    </div>
  );
};
