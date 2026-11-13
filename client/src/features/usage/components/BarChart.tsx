import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import type { BarColumn, BarMarker } from '../logic/bars';
import { axisLabelled, barMax } from '../logic/bars';

/*
 * The bar chart a tab draws (docs/mockups/usage.html, `bars`, `.chart` and `.legend`): one column per
 * bucket, each stacked from its parts in their colours, two dashed guide lines labelled on the left
 * (the half and the whole of the tallest), a label under the columns the width has room for (the count rule and what fits, `axisLabelled`), and an optional tick
 * across a column for the same bucket a week earlier. Waiting's cards finished per week is one part
 * per column; Trends' per day is one part per agent or model. A column says what it holds in a
 * tooltip. A marker (the picker's cap changes) is a dashed amber line at the left of its column with a
 * word above it; what it says is also in that column's tooltip, since the line is not read out. With `focusable` each column is an image of its own that the keyboard reaches (a few
 * columns); without it the whole chart is one image and its numbers are in the table beside it (a
 * column per day of a long range).
 */

export const BarChart = ({
  columns,
  label,
  format,
  focusable,
  markers = [],
}: {
  readonly columns: ReadonlyArray<BarColumn>;
  /** The chart's name, for a screen reader. */
  readonly label: string;
  /** How a guide line's figure reads. */
  readonly format: (value: number) => string;
  readonly focusable: boolean;
  /** Dashed lines across the chart at a column's left edge, with a label above. */
  readonly markers?: ReadonlyArray<BarMarker>;
}): ReactElement => {
  const max = barMax(columns);
  const axis = useRef<HTMLDivElement>(null);
  const [axisWidth, setAxisWidth] = useState(0);
  useEffect(() => {
    const row = axis.current;
    if (row === null) {
      return undefined;
    }
    const measure = (): void => setAxisWidth(row.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(row);
    return (): void => {
      watch.disconnect();
    };
  }, []);
  const labelled = axisLabelled(
    columns.length,
    axisWidth,
    Math.max(0, ...columns.map((column) => column.axis.length)),
  );
  const body = (
    <>
      {[0.5, 1].map((fraction) => (
        <span
          key={fraction}
          aria-hidden="true"
          style={{ bottom: `${fraction * 100}%` }}
          className="pointer-events-none absolute right-0 left-0 border-t border-dashed border-line"
        >
          <span className="absolute right-[calc(100%+6px)] -translate-y-1/2 font-mono text-micro leading-none whitespace-nowrap text-faint">
            {format(max * fraction)}
          </span>
        </span>
      ))}
      {columns.map((column) => (
        <Tooltip key={column.key} content={column.tip}>
          <div
            {...(focusable ? { role: 'img', tabIndex: 0, 'aria-label': column.tip } : {})}
            className="relative flex h-full min-w-0 flex-1 flex-col-reverse hover:brightness-125 focus-visible:outline-2 focus-visible:outline-acc"
          >
            {column.parts
              .filter((part) => part.value > 0)
              .map((part) => (
                <i
                  key={part.key}
                  aria-hidden="true"
                  className={cx(
                    'block w-full flex-none [&:not(:first-child)]:shadow-[inset_0_-1px_0_var(--color-region)]',
                    part.colour,
                  )}
                  style={{ height: `${((part.value / max) * 100).toFixed(2)}%` }}
                />
              ))}
            {column.tick === undefined || column.tick === null ? null : (
              <b
                aria-hidden="true"
                className="absolute right-0 left-0 h-0 border-t-2 border-fg opacity-55"
                style={{ bottom: `${((column.tick / max) * 100).toFixed(2)}%` }}
              />
            )}
          </div>
        </Tooltip>
      ))}
      {markers.map((marker) => (
        <span
          key={marker.index}
          aria-hidden="true"
          style={{ left: `${((marker.index / columns.length) * 100).toFixed(2)}%` }}
          className="pointer-events-none absolute -top-0.5 bottom-0 border-l border-dashed border-warn"
        >
          <span className="absolute -top-4 left-[5px] text-micro leading-none font-medium whitespace-nowrap text-warn">
            {marker.label}
          </span>
        </span>
      ))}
    </>
  );
  const barsClass =
    'relative ml-10 flex h-[170px] items-end gap-0.5 border-b border-line-solid max-[700px]:ml-[34px] max-[700px]:h-[140px]';
  const axisClass = 'ml-10 flex gap-0.5 pt-1.5 max-[700px]:ml-[34px]';
  return (
    <div className={cx('px-0 pb-1', markers.length === 0 ? 'pt-2' : 'pt-6')}>
      {focusable ? (
        <div role="group" aria-label={label} className={barsClass}>
          {body}
        </div>
      ) : (
        <div role="img" aria-label={label} className={barsClass}>
          {body}
        </div>
      )}
      <div ref={axis} aria-hidden="true" className={axisClass}>
        {columns.map((column, index) => (
          <span
            key={column.key}
            className="flex min-w-0 flex-1 justify-center font-mono text-micro leading-none whitespace-nowrap text-faint"
          >
            {labelled(index) ? column.axis : ''}
          </span>
        ))}
      </div>
    </div>
  );
};

/** The key over a chart: a swatch and a name for each series. */
export const Legend = ({
  entries,
}: {
  readonly entries: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly colour: string;
  }>;
}): ReactElement => (
  <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 px-[18px] pt-2.5 text-label text-dim">
    {entries.map((entry) => (
      <li key={entry.key} className="inline-flex items-center gap-1.5">
        <i aria-hidden="true" className={cx('h-2 w-2.5 rounded-[1px]', entry.colour)} />
        {entry.label}
      </li>
    ))}
  </ul>
);
