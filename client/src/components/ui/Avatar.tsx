import type { ReactElement } from 'react';

import { Icon } from './Icon';

/** "Grace Hopper" is "GH"; a single word gives its first two letters. */
export const initialsOf = (name: string): string => {
  const [first = '', second] = name.trim().split(/\s+/);
  const letters =
    second === undefined ? first.slice(0, 2) : `${first.charAt(0)}${second.charAt(0)}`;
  return letters.toUpperCase();
};

/** A person as a 30px round mark with their initials; a person icon until a name is known. */
export const Avatar = ({ name }: { readonly name?: string }): ReactElement => (
  <span
    role="img"
    aria-label={name ?? 'Your account'}
    className="grid size-[30px] flex-none place-items-center rounded-round bg-hover text-meta leading-none font-semibold text-fg"
  >
    {name === undefined ? <Icon name="user" size={16} /> : initialsOf(name)}
  </span>
);
