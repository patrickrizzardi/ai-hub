import type { MouseEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { CheckState } from './Checkbox';
import { Checkbox } from './Checkbox';
import { Icon } from './Icon';

interface CollapsibleGroupHeaderProps {
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The group's own checkbox: attaches or detaches everything in it, half-ticked for some. */
  readonly checked: CheckState;
  readonly onCheckedChange: (checked: boolean) => void;
  /** How many of the group are attached, for example "3 of 12 attached". */
  readonly count?: ReactNode;
  /** The group's total, right-aligned and mono, such as its token cost. */
  readonly total?: ReactNode;
  /** A small tag after the label, such as "built-in" or "custom". */
  readonly source?: ReactNode;
}

/**
 * The header of one group in a grouped list: a tri-state checkbox for the whole group, the label,
 * how many are attached, a total, and a chevron that folds the rows away.
 */
export const CollapsibleGroupHeader = ({
  label,
  open,
  onOpenChange,
  checked,
  onCheckedChange,
  count,
  total,
  source,
}: CollapsibleGroupHeaderProps): ReactElement => {
  const stop = (event: MouseEvent<HTMLElement>): void => event.stopPropagation();
  return (
    <div
      role="row"
      onClick={() => onOpenChange(!open)}
      className="grid h-group-head cursor-pointer grid-cols-[16px_auto_auto_1fr_52px_14px] items-center gap-3 border-b border-line bg-bg px-2.5 text-ui leading-none"
    >
      <span className="grid place-items-center" onClick={stop}>
        <Checkbox
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-label={`Attach all in ${label}`}
        />
      </span>
      <b className="font-semibold">{label}</b>
      <span className="font-mono text-micro font-medium text-faint">{source}</span>
      <span className="text-small text-faint">{count}</span>
      <span className="text-right font-mono text-small text-dim">{total}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${label}`}
        onClick={(event) => {
          stop(event);
          onOpenChange(!open);
        }}
        className="grid place-items-center border-0 bg-transparent p-0 text-dim"
      >
        <Icon
          name="chevron"
          size={16}
          className={cx('transition-transform', open && 'rotate-90')}
        />
      </button>
    </div>
  );
};
