import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { fieldSurface } from './TextInput';

interface SearchBoxProps extends Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'> {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Required: the box has no visible label, so this names it (for example "Search rules"). */
  readonly 'aria-label': string;
}

/** The search field at the top of every list. */
export const SearchBox = ({
  value,
  onValueChange,
  className,
  ...rest
}: SearchBoxProps): ReactElement => (
  <div
    className={cx(
      fieldSurface,
      'flex min-w-0 items-center gap-2 px-2.5 py-[7px] text-faint',
      className,
    )}
  >
    <Icon name="search" size={15} />
    <input
      type="search"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
      className="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-ui leading-normal text-fg outline-none placeholder:text-placeholder"
      {...rest}
    />
  </div>
);
