import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface FilterChipProps extends Omit<ComponentProps<'button'>, 'onChange'> {
  readonly pressed: boolean;
  readonly onPressedChange: (pressed: boolean) => void;
  /** How many items the filter matches. */
  readonly count?: number;
  /** What the filter means, for a chip whose label could be read two ways. */
  readonly tip?: string;
  /**
   * A chip on its own surface with a hairline, for a filter row that sits on the page's ground with
   * no bar under it (the Lessons page's statuses); its count lights with it.
   */
  readonly framed?: boolean;
  readonly multiSelect?: boolean;
}

/** A toggle in a list's filter row. On is the raised fill; filters are not selection, so no cyan edge. */
export const FilterChip = ({
  pressed,
  onPressedChange,
  count,
  tip,
  framed = false,
  multiSelect = false,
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
        'rounded-control text-label leading-none font-medium whitespace-nowrap',
        framed
          ? cx(
              'inline-flex items-center gap-1.5 px-[9px] py-1.5 ring-1 ring-inset',
              pressed
                ? 'bg-hover text-fg ring-line-strong'
                : 'bg-surface text-dim ring-line hover:bg-surface-2 hover:text-fg',
            )
          : cx(
              'px-[9px] py-[5px]',
              pressed
                ? 'bg-hover text-fg'
                : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
            ),
        className,
      )}
      {...rest}
    >
      {multiSelect && pressed ? <Icon name="check" size={12} strokeWidth={2.2} /> : null}
      {children}
      {count === undefined ? null : (
        <em
          className={cx(
            'font-mono text-micro not-italic',
            framed && pressed ? 'text-fg' : 'text-dim',
            !framed && 'ml-[5px]',
          )}
        >
          {count}
        </em>
      )}
    </button>
  );
  return tip === undefined ? chip : <Tooltip content={tip}>{chip}</Tooltip>;
};
