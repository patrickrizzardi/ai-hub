import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { CheckState } from './Checkbox';

interface SwitchProps {
  /** On, off, or `indeterminate` for some of a selection. */
  readonly checked: CheckState;
  /** A click on a half-on switch turns it on. */
  readonly onCheckedChange: (checked: boolean) => void;
  readonly label: ReactNode;
  /** One dim line under the label. */
  readonly description?: ReactNode;
  /** Right-aligned, mono: a figure such as a token count. */
  readonly figure?: ReactNode;
  readonly disabled?: boolean;
  /**
   * A change is on its way: the switch looks as disabled does and ignores presses, but keeps focus
   * (aria-disabled), so focus is not dropped to the page while it waits.
   */
  readonly waiting?: boolean;
}

/**
 * A setting that is on or off, as one row: the switch, its label, and a figure. The whole row is
 * the control (role switch), so it is one tab stop and Space flips it.
 */
export const Switch = ({
  checked,
  onCheckedChange,
  label,
  description,
  figure,
  disabled = false,
  waiting = false,
}: SwitchProps): ReactElement => (
  <button
    type="button"
    role="switch"
    aria-checked={checked === 'indeterminate' ? 'mixed' : checked}
    disabled={disabled}
    aria-disabled={waiting || undefined}
    onClick={() => {
      if (!waiting) {
        onCheckedChange(checked !== true);
      }
    }}
    className="grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-0.5 rounded-control border-0 bg-transparent px-2.5 py-2 text-left hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
  >
    <span
      aria-hidden="true"
      className={cx(
        'relative row-span-2 h-4 w-7 rounded-[9px] transition-colors',
        checked === true && 'bg-acc',
        checked === false && 'bg-hover',
        checked === 'indeterminate' && 'bg-acc-edge',
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 size-3 rounded-round transition-[left]',
          checked === true && 'left-[14px] bg-fg',
          checked === false && 'left-0.5 bg-dim',
          checked === 'indeterminate' && 'left-2 bg-fg',
        )}
      />
    </span>
    <b className="text-row leading-[1.3] font-medium">{label}</b>
    <span className="row-span-2 font-mono text-small text-faint">{figure}</span>
    {description === undefined ? null : (
      <small className="col-start-2 text-small leading-[1.4] text-dim">{description}</small>
    )}
  </button>
);
