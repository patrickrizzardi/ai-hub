import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { fieldSurface } from './TextInput';

interface SearchBoxProps extends Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'> {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Required: the box has no visible label, so this names it (for example "Search rules"). */
  readonly 'aria-label': string;
  /** Shows a clear button while the box holds text, and Esc clears it too. */
  readonly clearable?: boolean;
}

/** The search field at the top of every list. */
export const SearchBox = ({
  value,
  onValueChange,
  clearable = false,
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
      onKeyDown={(event) => {
        if (clearable && event.key === 'Escape' && value !== '') {
          event.preventDefault();
          onValueChange('');
        }
      }}
      className={cx(
        'min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-ui leading-normal text-fg outline-none placeholder:text-placeholder',
        // the browser draws its own clear mark in a search field; the clearable box has its own
        clearable && '[&::-webkit-search-cancel-button]:hidden',
      )}
      {...rest}
    />
    {clearable && value !== '' ? (
      <button
        type="button"
        aria-label="Clear search"
        onClick={() => onValueChange('')}
        className="-mr-1 grid size-6 flex-none place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-hover hover:text-fg max-[760px]:size-10"
      >
        <Icon name="close" size={12} />
      </button>
    ) : null}
  </div>
);
