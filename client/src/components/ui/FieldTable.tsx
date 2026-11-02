import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

/*
 * The changed-fields table of the approved Inbox mockup: one row per field a change touches, with
 * the value before on a red wash and the value after on a green one. A table that shows only what
 * a request sets (a new item) has two columns. At phone width the columns stack: the field name
 * heads the row and Before and After become small labels above their values.
 */

const threeColumns = 'grid-cols-[130px_minmax(0,1fr)_minmax(0,1fr)]';
const twoColumns = 'grid-cols-[130px_minmax(0,1fr)]';
const stacked = 'max-[760px]:grid-cols-[minmax(0,1fr)]';

/** The frame: a hairline ring with the rows clipped to its corners. */
export const FieldTable = ({
  'aria-label': label,
  children,
}: {
  readonly 'aria-label': string;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="table"
    aria-label={label}
    className="overflow-hidden rounded-control ring-1 ring-line ring-inset"
  >
    {children}
  </div>
);

/** The Field, Before, After header. It is hidden at phone width, where each value is labelled. */
export const FieldHeadRow = (): ReactElement => (
  <div role="row" className={cx('grid bg-surface max-[760px]:hidden', threeColumns)}>
    {['Field', 'Before', 'After'].map((name) => (
      <span key={name} role="columnheader" className="px-3 py-2 text-small font-medium text-dim">
        {name}
      </span>
    ))}
  </div>
);

/** A value cell's side: the removed value on red, the added one on green. */
const sides = {
  before: 'bg-crit-wash',
  after: 'bg-ok-wash',
} as const;

const Value = ({
  side,
  children,
}: {
  readonly side: keyof typeof sides;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="cell"
    className={cx(
      'flex min-w-0 flex-wrap content-start gap-1.5 px-3 py-2.5 text-ui leading-normal [overflow-wrap:anywhere] shadow-[inset_1px_0_0_var(--color-line-solid)] max-[760px]:px-3 max-[760px]:py-2 max-[760px]:shadow-none',
      sides[side],
    )}
  >
    <span className="hidden basis-full text-micro font-medium text-dim max-[760px]:block">
      {side === 'before' ? 'Before' : 'After'}
    </span>
    {children}
  </div>
);

interface FieldRowProps {
  /** The field's name, such as "Tools". */
  readonly label: string;
  /** The value before the change; leave it out for a table that shows only what is set. */
  readonly before?: ReactNode;
  readonly after: ReactNode;
}

/** One field: its name, then the value before and after. */
export const FieldRow = ({ label, before, after }: FieldRowProps): ReactElement => (
  <div
    role="row"
    className={cx(
      'grid border-t border-line-solid first:border-t-0',
      before === undefined ? twoColumns : threeColumns,
      stacked,
    )}
  >
    <span
      role="rowheader"
      className="px-3 py-2.5 text-ui leading-normal font-medium text-prose max-[760px]:border-b max-[760px]:border-line-solid max-[760px]:pt-2 max-[760px]:pb-1"
    >
      {label}
    </span>
    {before === undefined ? null : <Value side="before">{before}</Value>}
    <Value side="after">{after}</Value>
  </div>
);

/** "None": a value that is empty, set apart from a value that reads "none". */
export const FieldNone = ({
  children = 'None',
}: {
  readonly children?: ReactNode;
}): ReactElement => <span className="text-dim italic">{children}</span>;
