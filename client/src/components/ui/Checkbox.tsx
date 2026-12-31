import * as RadixCheckbox from '@radix-ui/react-checkbox';
import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type CheckState = boolean | 'indeterminate';

interface CheckboxProps extends Omit<
  ComponentProps<typeof RadixCheckbox.Root>,
  'checked' | 'onCheckedChange'
> {
  readonly checked: CheckState;
  readonly onCheckedChange?: (checked: boolean) => void;
  readonly locked?: boolean;
}

const boxLook = (checked: CheckState, locked = false): string =>
  cx(
    'relative inline-grid size-[15px] flex-none place-items-center rounded-box border-0 p-0',
    checked === false && 'bg-transparent ring-[1.5px] ring-control-edge ring-inset',
    checked === true && !locked && 'bg-acc text-on-acc',
    locked && 'cursor-not-allowed bg-dim text-bg',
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

export const CheckMark = ({
  checked,
  hatched = false,
}: {
  readonly checked: CheckState;
  readonly hatched?: boolean;
}): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      boxLook(checked),
      hatched &&
        '[background-image:repeating-linear-gradient(135deg,transparent_0_3px,var(--color-line-strong)_3px_4px)] opacity-50',
    )}
  >
    {checked === 'indeterminate' ? <span className="h-0.5 w-[7px] bg-acc" /> : null}
    {checked === true ? <Tick /> : null}
  </span>
);

export const Checkbox = ({
  checked,
  onCheckedChange,
  locked = false,
  className,
  ...rest
}: CheckboxProps): ReactElement => (
  <RadixCheckbox.Root
    checked={locked ? true : checked}
    onCheckedChange={(next) => {
      if (!locked) {
        onCheckedChange?.(next === true);
      }
    }}
    {...(locked ? { 'aria-disabled': true } : {})}
    className={cx(
      boxLook(locked ? true : checked, locked),
      'before:absolute before:-inset-1.5 before:content-[""]',
      checked === false && !locked && 'hover:ring-dim',
      'disabled:cursor-not-allowed disabled:opacity-40',
      className,
    )}
    {...rest}
  >
    <RadixCheckbox.Indicator className="grid place-items-center">
      {checked === 'indeterminate' && !locked ? (
        <span className="h-0.5 w-[7px] bg-acc" />
      ) : (
        <Tick />
      )}
    </RadixCheckbox.Indicator>
  </RadixCheckbox.Root>
);
