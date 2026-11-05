import type { MouseEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { CheckState } from './Checkbox';
import { Checkbox } from './Checkbox';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';

interface CollapsibleGroupHeaderProps {
  readonly label: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * The group's own checkbox: attaches or detaches everything in it, half-ticked for some. Omit it
   * for a group whose rows cannot be attached together; `leading` then takes its place.
   */
  readonly checked?: CheckState;
  readonly onCheckedChange?: (checked: boolean) => void;
  /** What the group's box does, for a box that could be read two ways. */
  readonly checkedTip?: string;
  /** The group's box cannot change, such as a group whose members something else grants. */
  readonly checkedDisabled?: boolean;
  /** A mark in the checkbox's place, such as the link sign of a group a role brings in. */
  readonly leading?: ReactNode;
  /** Explains the group, for a label that could be read two ways. */
  readonly labelTip?: string;
  /** A group of items not attached: the label is dimmed. */
  readonly muted?: boolean;
  /** How many of the group are attached, for example "3 of 12 attached". */
  readonly count?: ReactNode;
  /** `dim` for a count that says something to act on ("runs on Work"); `faint` is the quiet default. */
  readonly countTone?: 'faint' | 'dim';
  /** The group's total, right-aligned and mono, such as its token cost. */
  readonly total?: ReactNode;
  /** A small tag after the label, such as "built-in" or "custom". */
  readonly source?: ReactNode;
  /**
   * Links and buttons in place of the total, such as "Open project" and an add button. A click on
   * them never folds the group.
   */
  readonly actions?: ReactNode;
  /**
   * The fold chevron leads the row, before the label, for a group with no checkbox and no leading
   * mark (the Secrets page's projects); otherwise it ends the row.
   */
  readonly chevronFirst?: boolean;
}

/** The row's grid: lead, label, source, count, total or actions, and the chevron unless it leads. */
const columnsOf = (chevronFirst: boolean, withActions: boolean): string => {
  if (chevronFirst) {
    return 'grid-cols-[16px_auto_auto_minmax(0,1fr)_auto]';
  }
  return withActions
    ? 'grid-cols-[16px_auto_auto_minmax(0,1fr)_auto_14px]'
    : 'grid-cols-[16px_auto_auto_minmax(0,1fr)_52px_14px]';
};

const groupBox = (box: ReactElement, tip: string | undefined): ReactElement =>
  tip === undefined ? box : <Tooltip content={tip}>{box}</Tooltip>;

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
  checkedTip,
  checkedDisabled = false,
  leading,
  labelTip,
  muted = false,
  count,
  countTone = 'faint',
  total,
  source,
  actions,
  chevronFirst = false,
}: CollapsibleGroupHeaderProps): ReactElement => {
  const stop = (event: MouseEvent<HTMLElement>): void => event.stopPropagation();
  const chevron = (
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
      <Icon name="chevron" size={16} className={cx('transition-transform', open && 'rotate-90')} />
    </button>
  );
  const columns = columnsOf(chevronFirst, actions !== undefined);
  return (
    <div
      role="row"
      onClick={() => onOpenChange(!open)}
      className={cx(
        'grid h-group-head cursor-pointer items-center gap-3 border-b border-line bg-bg px-2.5 text-ui leading-none',
        columns,
      )}
    >
      <span className="grid place-items-center" onClick={stop}>
        {chevronFirst ? chevron : null}
        {!chevronFirst && checked === undefined ? leading : null}
        {!chevronFirst && checked !== undefined
          ? groupBox(
              <Checkbox
                checked={checked}
                disabled={checkedDisabled}
                {...(onCheckedChange === undefined ? {} : { onCheckedChange })}
                aria-label={`Attach all in ${label}`}
              />,
              checkedTip,
            )
          : null}
      </span>
      {labelTip === undefined ? (
        <b className={cx('font-semibold', muted && 'text-dim')}>{label}</b>
      ) : (
        <Tooltip content={labelTip}>
          <b className={cx('font-semibold', muted && 'text-dim')}>{label}</b>
        </Tooltip>
      )}
      <span className="font-mono text-micro font-medium whitespace-nowrap text-faint">
        {source}
      </span>
      <span
        className={cx(
          'truncate text-small leading-[1.3]',
          countTone === 'dim' ? 'text-dim' : 'text-faint',
        )}
      >
        {count}
      </span>
      {actions === undefined ? (
        <span className="text-right font-mono text-small text-dim">{total}</span>
      ) : (
        <span className="flex items-center gap-1" onClick={stop}>
          {actions}
        </span>
      )}
      {chevronFirst ? null : chevron}
    </div>
  );
};
