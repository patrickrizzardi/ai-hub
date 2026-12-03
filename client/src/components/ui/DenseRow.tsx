import type { KeyboardEvent, MouseEvent, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { CheckState } from './Checkbox';
import { Checkbox } from './Checkbox';
import { Tooltip } from './Tooltip';

/** The scrolling container for a header row and its rows. `label` names the table. */
export const DenseList = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="table"
    aria-label={label}
    className="grid min-h-0 flex-1 content-start overflow-x-hidden overflow-y-auto border-t border-line"
  >
    {children}
  </div>
);

/** A list's column header: 30px, faint, hairline underneath. Hold SortableTableHeaders in it. */
export const DenseHeaderRow = ({
  columns,
  children,
}: {
  /** The CSS grid-template-columns shared with the rows beneath. */
  readonly columns: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="row"
    style={{ gridTemplateColumns: columns }}
    className="sticky top-0 z-[1] grid h-row-head items-center gap-3 border-b border-line bg-region px-2.5 text-meta leading-none font-medium text-faint"
  >
    {children}
  </div>
);

interface DenseRowProps {
  /** The CSS grid-template-columns shared with the header; the first column holds the checkbox. */
  readonly columns: string;
  /** Marks the row whose details are open: a raised fill and a 2px cyan left edge. */
  readonly selected?: boolean;
  /** The attachment: ticked, unticked or half-ticked. Omit it for a row with no checkbox. */
  readonly checked?: CheckState;
  readonly onCheckedChange?: (checked: boolean) => void;
  /** Names the checkbox for screen readers, usually "Attach <item>". */
  readonly checkboxLabel?: string;
  /** The box cannot change, such as a project that is not ready to be attached yet. */
  readonly checkboxDisabled?: boolean;
  /** What a click on the box will do, for a box that could be read two ways. */
  readonly checkboxTip?: string;
  /** Ticked by something else (an org group): the grey, locked tick, which a click cannot change. */
  readonly checkboxLocked?: boolean;
  /** On a phone the row grows to 44px, a finger's target. */
  readonly touch?: boolean;
  /** Called when the row itself is clicked or activated by keyboard, not its checkbox. */
  readonly onSelect?: () => void;
  /** A staged change waiting to be saved: a faint cyan wash. */
  readonly staged?: boolean;
  /** The row's details are open beneath it: a lifted fill that runs into the details. */
  readonly expanded?: boolean;
  /** A row inside a group: indented under the group's header. */
  readonly indent?: boolean;
  readonly children: ReactNode;
}

/** The row's look: its height, indent, hover, and the fill of a selected, opened or staged row. */
const rowClasses = ({
  selected,
  expanded,
  staged,
  indent,
  touch,
  selectable,
}: {
  readonly selected: boolean;
  readonly expanded: boolean | undefined;
  readonly staged: boolean;
  readonly indent: boolean;
  readonly touch: boolean;
  readonly selectable: boolean;
}): string =>
  cx(
    'grid h-row items-center gap-3 border-b border-line pr-2.5 text-row leading-none',
    touch && 'max-sm:h-11',
    indent ? 'pl-[22px]' : 'pl-2.5',
    selectable && 'cursor-pointer',
    selected ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]' : 'hover:bg-surface-2',
    expanded === true && !selected && 'border-b-transparent bg-surface-2',
    staged && !selected && expanded !== true && 'bg-acc-wash',
  );

/**
 * One 36px list row. The checkbox is the attachment and a click on the rest of the row opens the
 * item, so the two never trigger each other.
 */
export const DenseRow = ({
  columns,
  selected = false,
  checked,
  onCheckedChange,
  checkboxLabel,
  checkboxDisabled = false,
  checkboxTip,
  checkboxLocked = false,
  touch = false,
  onSelect,
  staged = false,
  expanded,
  indent = false,
  children,
}: DenseRowProps): ReactElement => {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      onSelect?.();
    }
  };
  const stop = (event: MouseEvent<HTMLElement>): void => event.stopPropagation();
  const box =
    checked === undefined ? null : (
      <Checkbox
        checked={checked}
        disabled={checkboxDisabled}
        locked={checkboxLocked}
        {...(onCheckedChange === undefined ? {} : { onCheckedChange })}
        {...(checkboxLabel === undefined ? {} : { 'aria-label': checkboxLabel })}
      />
    );
  return (
    <div
      role="row"
      tabIndex={onSelect === undefined ? undefined : 0}
      aria-selected={onSelect === undefined ? undefined : selected}
      aria-expanded={expanded}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      style={{ gridTemplateColumns: columns }}
      className={rowClasses({
        selected,
        expanded,
        staged,
        indent,
        touch,
        selectable: onSelect !== undefined,
      })}
    >
      {box === null ? (
        <span />
      ) : (
        <span className="grid place-items-center" onClick={stop}>
          {checkboxTip === undefined ? box : <Tooltip content={checkboxTip}>{box}</Tooltip>}
        </span>
      )}
      {children}
    </div>
  );
};
