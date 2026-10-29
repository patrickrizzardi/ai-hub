import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface RoleChipProps {
  readonly name: string;
  /** `md` is a picker's chip; `sm` the inline mono chip in a summary line. */
  readonly size?: 'sm' | 'md';
  /** Bulk edit: how many of the selection have the role, as "1/3". */
  readonly count?: string;
  /** Only some of the selection have it: the chip dims. */
  readonly partial?: boolean;
  /** What the chip means here, such as "Only on executor. Click to give it to all 3." */
  readonly tip?: string;
  /** Shows a cross that removes the role from what is being edited. */
  readonly onRemove?: () => void;
  /** Makes the chip itself a button, such as "give this role to every selected agent". */
  readonly onClick?: () => void;
}

/** A role, cyan on its soft fill: roles change what an agent loads, so they read as live. */
export const RoleChip = ({
  name,
  size = 'md',
  count,
  partial = false,
  tip,
  onRemove,
  onClick,
}: RoleChipProps): ReactElement => {
  const look = cx(
    'inline-flex items-center gap-1.5 rounded-chip leading-none whitespace-nowrap',
    size === 'md'
      ? 'px-[9px] py-[5px] font-mono text-small font-medium'
      : 'px-1.5 py-0.5 font-mono text-meta font-medium',
    partial ? 'bg-surface-2 text-dim' : 'bg-acc-soft text-acc',
  );
  const text = count === undefined ? name : `${name} ${count}`;
  const body =
    onClick === undefined ? (
      <span tabIndex={tip === undefined ? undefined : 0}>{text}</span>
    ) : (
      <button type="button" onClick={onClick} className="border-0 bg-transparent p-0 text-inherit">
        {text}
      </button>
    );
  return (
    <span className={look}>
      {tip === undefined ? body : <Tooltip content={tip}>{body}</Tooltip>}
      {onRemove === undefined ? null : (
        <button
          type="button"
          aria-label={`Remove role ${name}`}
          onClick={onRemove}
          className="grid place-items-center border-0 bg-transparent p-0 text-faint hover:text-fg"
        >
          <Icon name="close" size={11} />
        </button>
      )}
    </span>
  );
};
