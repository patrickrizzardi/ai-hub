import type { ReactElement } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { sparkHeights } from '../logic/bars';

export const Spark = ({
  values,
  label,
  barWidth = 9,
  mark = null,
}: {
  readonly values: ReadonlyArray<number>;
  readonly label: string;
  readonly barWidth?: number;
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
