import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Tooltip } from './Tooltip';

interface FilterChipProps extends Omit<ComponentProps<'button'>, 'onChange'> {
  readonly pressed: boolean;
  readonly onPressedChange: (pressed: boolean) => void;
  /** How many items the filter matches. */
  readonly count?: number;
  /** What the filter means, for a chip whose label could be read two ways. */
  readonly tip?: string;
}

/** A toggle in a list's filter row. On is the raised fill; filters are not selection, so no cyan edge. */
export const FilterChip = ({
  pressed,
  onPressedChange,
  count,
  tip,
  className,
  children,
  ...rest
}: FilterChipProps): ReactElement => {
  const chip = (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cx(
        'rounded-control px-[9px] py-[5px] text-label leading-none font-medium whitespace-nowrap',
        pressed ? 'bg-hover text-fg' : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
        className,
      )}
      {...rest}
    >
      {children}
      {count === undefined ? null : (
        <em className="ml-[5px] font-mono text-micro text-faint not-italic">{count}</em>
      )}
    </button>
  );
  return tip === undefined ? chip : <Tooltip content={tip}>{chip}</Tooltip>;
};
