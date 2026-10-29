import type { ReactElement } from 'react';

import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';

/** The share at which a meter turns amber. */
export const meterWarnFrom = 80;

interface MeterProps {
  readonly label: string;
  /** Percent used, 0 to 100. */
  readonly value: number;
  /** One line under the bar, such as "executor · 124k of 200k"; hidden when space is tight. */
  readonly detail?: string;
  readonly className?: string;
}

/** A label and value over a thin bar. Amber from 80%: how close you are to being stopped. */
export const Meter = ({ label, value, detail, className }: MeterProps): ReactElement => {
  const percent = clamp(Math.round(value), 0, 100);
  const hot = percent >= meterWarnFrom;
  return (
    <div className={cx('grid gap-1', className)}>
      <div className="flex justify-between text-label leading-none font-medium text-dim">
        <span>{label}</span>
        <b className={cx('font-mono font-medium tabular-nums', hot ? 'text-warn' : 'text-fg')}>
          {percent}%
        </b>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        {...(detail === undefined ? {} : { 'aria-valuetext': `${percent}% · ${detail}` })}
        className="h-1 overflow-hidden rounded-round bg-surface-2"
      >
        <i
          className={cx('block h-full rounded-round', hot ? 'bg-warn' : 'bg-acc')}
          style={{ width: `${percent}%` }}
        />
      </div>
      {detail === undefined ? null : (
        <small className="overflow-hidden text-micro leading-none text-ellipsis whitespace-nowrap text-faint @max-[1560px]:hidden">
          {detail}
        </small>
      )}
    </div>
  );
};
