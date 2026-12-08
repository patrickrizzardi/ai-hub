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
  /**
   * A setting that is always on and cannot be changed (what the image ships): the switch reads as
   * on with a muted track, keeps the row at full strength so its description stays readable, and
   * ignores presses. It stays focusable (aria-disabled) so a screen reader finds it.
   */
  readonly locked?: boolean;
  /** The id of text outside the row that explains the setting, read after the label. */
  readonly 'aria-describedby'?: string;
}

/**
 * The 28 × 16 track and knob, drawn only: a Switch row and the Scheduler's row switch share it. The
 * off track carries a 1px control-edge ring, since its fill alone is 1.00:1 on a selected row. A
 * parent with the `group/switch` class stretches the knob 12 → 16px while it is pressed.
 */
export const SwitchTrack = ({
  checked,
  locked = false,
  className,
}: {
  readonly checked: CheckState;
  readonly locked?: boolean;
  readonly className?: string;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'relative h-4 w-7 flex-none rounded-[9px] transition-colors motion-reduce:transition-none',
      checked === true && (locked ? 'bg-acc-edge' : 'bg-acc'),
      checked === false && 'bg-hover ring-1 ring-control-edge ring-inset',
      checked === 'indeterminate' && 'bg-acc-edge',
      className,
    )}
  >
    <span
      className={cx(
        'absolute top-0.5 size-3 rounded-round transition-[left,width] duration-150 group-active/switch:w-4 motion-reduce:transition-none',
        checked === true && 'left-[14px] bg-fg group-active/switch:left-2.5',
        checked === false && 'left-0.5 bg-dim',
        checked === 'indeterminate' && 'left-2 bg-fg',
      )}
    />
  </span>
);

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
  locked = false,
  'aria-describedby': describedBy,
}: SwitchProps): ReactElement => (
  <button
    type="button"
    role="switch"
    aria-checked={checked === 'indeterminate' ? 'mixed' : checked}
    disabled={disabled}
    aria-disabled={waiting || locked || undefined}
    aria-describedby={describedBy}
    onClick={() => {
      if (!waiting && !locked) {
        onCheckedChange(checked !== true);
      }
    }}
    className={cx(
      'grid w-full grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-0.5 rounded-control border-0 bg-transparent px-2.5 py-2 text-left',
      locked
        ? 'cursor-default'
        : 'hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
    )}
  >
    <SwitchTrack checked={checked} locked={locked} className="row-span-2" />
    <b className="text-row leading-[1.3] font-medium">
      {label}
      {locked ? <span className="sr-only">, locked on</span> : null}
    </b>
    <span className="row-span-2 font-mono text-small text-faint">{figure}</span>
    {description === undefined ? null : (
      <small className="col-start-2 text-small leading-[1.4] text-dim">{description}</small>
    )}
  </button>
);
