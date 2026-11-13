import type { ReactElement } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { sparkHeights } from '../logic/bars';

/*
 * The small chart in a table cell (docs/mockups/usage.html, `.wks`): a row of thin bars, one per
 * week or day, the tallest 18px. `label` says what the bars hold and is both the tooltip and the
 * name a screen reader reads; `mark` puts an amber line at the left of one bar (the week a
 * definition changed). It always sits inside a table row or a phone card, which are the Tab stops
 * and act on Enter, so it is an image and not a stop of its own.
 */

export const Spark = ({
  values,
  label,
  barWidth = 9,
  mark = null,
}: {
  readonly values: ReadonlyArray<number>;
  readonly label: string;
  /** The width of a bar in pixels. */
  readonly barWidth?: number;
  /** The index of the bar to mark, or null. */
  readonly mark?: number | null;
}): ReactElement => {
  const heights = sparkHeights(values);
  return (
    <Tooltip content={label}>
      <span
        role="img"
        aria-label={label}
        className="inline-flex h-[18px] items-end gap-0.5 align-middle"
      >
        {values.map((value, index) => (
          <i
            key={index}
            aria-hidden="true"
            className={cx(
              'block',
              value > 0 ? 'bg-acc opacity-75' : 'bg-surface-2',
              index === mark && 'shadow-[-2px_0_0_var(--color-warn)]',
            )}
            style={{ width: barWidth, height: heights[index] }}
          />
        ))}
      </span>
    </Tooltip>
  );
};
