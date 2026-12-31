import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface EventRowProps {
  readonly icon: ReactNode;
  readonly name: ReactNode;
  readonly detail: ReactNode;
  readonly trailing?: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tip?: string;
  readonly children?: ReactNode;
  readonly lineClassName?: string;
}

export const EventRow = ({
  icon,
  name,
  detail,
  trailing,
  open,
  onOpenChange,
  tip,
  children,
  lineClassName,
}: EventRowProps): ReactElement => {
  const line = (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onOpenChange(!open)}
      className={cx(
        'flex w-full min-w-0 items-center gap-2.5 rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui hover:bg-surface-2',
        lineClassName,
      )}
    >
      <span className="grid size-4 flex-none place-items-center text-faint">{icon}</span>
      <span className="flex-none font-semibold">{name}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-label leading-[1.3]">{detail}</span>
      {trailing}
      <Icon
        name="chevron"
        size={14}
        className={cx('text-faint transition-transform', open && 'rotate-90')}
      />
    </button>
  );
  return (
    <div className="min-w-0">
      {tip === undefined ? line : <Tooltip content={tip}>{line}</Tooltip>}
      {children}
    </div>
  );
};
