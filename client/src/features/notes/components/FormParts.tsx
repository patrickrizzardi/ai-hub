import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

/* The form's frame for one field: a label above it with its counter, the control, then its hint and its error. */

export const FormField = ({
  id,
  label,
  aside,
  asideBad = false,
  hint,
  error,
  children,
}: {
  readonly id: string;
  readonly label: string;
  /** The counter or a short qualifier on the label's line. */
  readonly aside?: ReactNode;
  readonly asideBad?: boolean;
  readonly hint?: ReactNode;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-1.5">
    <div className="flex items-baseline justify-between gap-3 text-ui font-medium text-prose">
      <label htmlFor={id}>{label}</label>
      {aside === undefined ? null : (
        <span
          className={cx('font-mono text-small font-normal', asideBad ? 'text-crit' : 'text-dim')}
        >
          {aside}
        </span>
      )}
    </div>
    {children}
    {error === undefined ? null : (
      <p id={`${id}-error`} className="m-0 flex items-center gap-1.5 text-small text-crit">
        <Icon name="warn" size={12} />
        {error}
      </p>
    )}
    {hint === undefined ? null : (
      <p id={`${id}-hint`} className="m-0 text-small leading-[1.45] text-dim">
        {hint}
      </p>
    )}
  </div>
);

/** A set of related choices (a segmented control with what follows it), named as a group. */
export const FormGroup = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div role="group" aria-label={label} className="grid gap-1.5">
    <span className="text-ui font-medium text-prose">{label}</span>
    {children}
  </div>
);

export const describedBy = (id: string, hasHint: boolean, error: string | undefined): string =>
  [hasHint ? `${id}-hint` : '', error === undefined ? '' : `${id}-error`].filter(Boolean).join(' ');
