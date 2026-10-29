import * as RadixCheckbox from '@radix-ui/react-checkbox';
import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

/** `indeterminate` is the half-ticked box: some of a group or selection has it. */
export type CheckState = boolean | 'indeterminate';

interface CheckboxProps extends Omit<
  ComponentProps<typeof RadixCheckbox.Root>,
  'checked' | 'onCheckedChange'
> {
  readonly checked: CheckState;
  /** A click on a half-ticked box reports `true`: ticking everything is the next step. */
  readonly onCheckedChange?: (checked: boolean) => void;
}

/**
 * The box that attaches an item. Unticked is a faint outline, ticked a cyan fill, and half-ticked
 * a cyan outline with a bar. It needs an accessible name (`aria-label`, or a wrapping `label`).
 */
export const Checkbox = ({
  checked,
  onCheckedChange,
  className,
  ...rest
}: CheckboxProps): ReactElement => (
  <RadixCheckbox.Root
    checked={checked}
    onCheckedChange={(next) => onCheckedChange?.(next === true)}
    className={cx(
      'relative inline-grid size-[15px] flex-none place-items-center rounded-box border-0 p-0',
      'before:absolute before:-inset-1.5 before:content-[""]',
      checked === false && 'bg-transparent ring-[1.5px] ring-faint ring-inset hover:ring-dim',
      checked === true && 'bg-acc text-on-acc',
      checked === 'indeterminate' && 'bg-transparent text-acc ring-[1.5px] ring-acc ring-inset',
      'disabled:cursor-not-allowed disabled:opacity-40',
      className,
    )}
    {...rest}
  >
    <RadixCheckbox.Indicator className="grid place-items-center">
      {checked === 'indeterminate' ? (
        <span className="h-0.5 w-[7px] bg-acc" />
      ) : (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width={11}
          height={11}
          fill="none"
          stroke="currentColor"
          strokeWidth={4}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )}
    </RadixCheckbox.Indicator>
  </RadixCheckbox.Root>
);
