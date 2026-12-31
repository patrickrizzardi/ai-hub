import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';

export const initialsOf = (name: string): string => {
  const [first = '', second] = name.trim().split(/\s+/);
  const letters =
    second === undefined ? first.slice(0, 2) : `${first.charAt(0)}${second.charAt(0)}`;
  return letters.toUpperCase();
};

const look =
  'grid size-[30px] flex-none place-items-center rounded-round bg-hover text-meta leading-none font-semibold text-fg';

export const Avatar = ({ name }: { readonly name?: string }): ReactElement => (
  <span role="img" aria-label={name ?? 'Your account'} className={look}>
    {name === undefined ? <Icon name="user" size={16} /> : initialsOf(name)}
  </span>
);

export const AvatarButton = ({
  name,
  hiddenLabel,
  className,
  ...rest
}: ComponentProps<'button'> & {
  readonly name: string;
  readonly hiddenLabel: string;
}): ReactElement => (
  <button
    type="button"
    className={cx(
      look,
      'cursor-pointer border-0 p-0 transition-shadow duration-150',
      'hover:shadow-[inset_0_0_0_1px_var(--color-line-strong)]',
      'aria-expanded:shadow-[inset_0_0_0_1px_var(--color-acc-edge)]',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc',
      className,
    )}
    {...rest}
  >
    <span>{initialsOf(name)}</span>
    <span className="sr-only">{` ${hiddenLabel}`}</span>
  </button>
);
