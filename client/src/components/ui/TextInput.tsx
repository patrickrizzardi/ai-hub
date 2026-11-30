import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

/** The shared look of a one-line field: dark well, hairline, cyan edge while focused. */
export const fieldSurface =
  'bg-bg ring-1 ring-control-edge ring-inset rounded-control focus-within:ring-acc';

export const TextInput = ({
  className,
  type = 'text',
  ...rest
}: ComponentProps<'input'>): ReactElement => (
  <input
    type={type}
    className={cx(
      fieldSurface,
      'w-full border-0 px-3 py-[9px] text-body leading-normal outline-none',
      'placeholder:text-placeholder disabled:opacity-40',
      // a value the form refuses keeps a red edge, focused or not
      'aria-invalid:ring-crit!',
      className,
    )}
    {...rest}
  />
);
