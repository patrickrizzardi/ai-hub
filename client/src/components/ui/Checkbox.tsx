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
 * The box that attaches an item. Unticked is a grey outline, ticked a cyan fill, and half-ticked
 * a cyan outline with a bar. It needs an accessible name (`aria-label`, or a wrapping `label`).
 */
const boxLook = (checked: CheckState): string =>
  cx(
    'relative inline-grid size-[15px] flex-none place-items-center rounded-box border-0 p-0',
    checked === false && 'bg-transparent ring-[1.5px] ring-control-edge ring-inset',
    checked === true && 'bg-acc text-on-acc',
    checked === 'indeterminate' && 'bg-transparent text-acc ring-[1.5px] ring-acc ring-inset',
  );

const Tick = (): ReactElement => (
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
);

/**
 * The box's look with no behaviour of its own, for a row whose selection is carried by the row
 * (a multi-select list option): the row is the control, so the mark is hidden from assistive tech.
 */
export const CheckMark = ({ checked }: { readonly checked: CheckState }): ReactElement => (
  <span aria-hidden="true" className={boxLook(checked)}>
    {checked === 'indeterminate' ? <span className="h-0.5 w-[7px] bg-acc" /> : null}
    {checked === true ? <Tick /> : null}
  </span>
);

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
      boxLook(checked),
      'before:absolute before:-inset-1.5 before:content-[""]',
      checked === false && 'hover:ring-dim',
      'disabled:cursor-not-allowed disabled:opacity-40',
      className,
    )}
    {...rest}
  >
    <RadixCheckbox.Indicator className="grid place-items-center">
      {checked === 'indeterminate' ? <span className="h-0.5 w-[7px] bg-acc" /> : <Tick />}
    </RadixCheckbox.Indicator>
  </RadixCheckbox.Root>
);
