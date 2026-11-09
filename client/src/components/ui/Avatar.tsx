import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';

/** "Grace Hopper" is "GH"; a single word gives its first two letters. */
export const initialsOf = (name: string): string => {
  const [first = '', second] = name.trim().split(/\s+/);
  const letters =
    second === undefined ? first.slice(0, 2) : `${first.charAt(0)}${second.charAt(0)}`;
  return letters.toUpperCase();
};

const look =
  'grid size-[30px] flex-none place-items-center rounded-round bg-hover text-meta leading-none font-semibold text-fg';

/** A person as a 30px round mark with their initials; a person icon until a name is known. */
export const Avatar = ({ name }: { readonly name?: string }): ReactElement => (
  <span role="img" aria-label={name ?? 'Your account'} className={look}>
    {name === undefined ? <Icon name="user" size={16} /> : initialsOf(name)}
  </span>
);

/**
 * The avatar as a button, such as the one that opens the account menu: a hairline on hover, a cyan
 * edge while what it opens is open, and a round focus ring. The caller names it (`aria-label`); the
 * initials are only its face.
 */
export const AvatarButton = ({
  name,
  className,
  ...rest
}: ComponentProps<'button'> & { readonly name: string }): ReactElement => (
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
    <span aria-hidden="true">{initialsOf(name)}</span>
  </button>
);
