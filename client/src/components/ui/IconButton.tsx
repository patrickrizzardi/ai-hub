import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

interface IconButtonProps extends ComponentProps<'button'> {
  /** Required: the button has no text, so this is its name for screen readers and tooltips. */
  readonly 'aria-label': string;
  /** A panel or drawer the button opens is showing: the icon turns cyan on a raised fill. */
  readonly active?: boolean;
}

/** The top bar's 34px quiet icon button (chat, close). */
export const IconButton = ({
  active = false,
  type = 'button',
  className,
  ...rest
}: IconButtonProps): ReactElement => (
  <button
    type={type}
    className={cx(
      'grid size-[34px] place-items-center rounded-control border-0 transition-colors',
      active ? 'bg-hover text-acc' : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
      className,
    )}
    {...rest}
  />
);
