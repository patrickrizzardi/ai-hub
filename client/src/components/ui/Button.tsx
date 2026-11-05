import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'toggle'
  | 'ghost'
  | 'danger'
  | 'danger-solid'
  | 'warn'
  | 'warn-outline';
export type ButtonSize = 'sm' | 'md';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-acc text-on-acc hover:bg-acc-2',
  secondary: 'bg-surface-2 text-fg ring-1 ring-line ring-inset hover:bg-hover',
  // a secondary button that lights up while its panel is open (aria-pressed), as New session does
  toggle:
    'bg-surface-2 text-fg ring-1 ring-line ring-inset hover:bg-hover aria-pressed:bg-acc-soft aria-pressed:text-acc aria-pressed:ring-acc',
  ghost: 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
  danger: 'bg-transparent text-crit ring-1 ring-crit-edge ring-inset hover:bg-surface-2',
  // the red twin of `primary`: the step that sends a refusal
  'danger-solid': 'bg-crit text-on-crit hover:brightness-110',
  warn: 'bg-warn text-on-warn',
  // the amber twin of `danger`: a step you can take that costs something, such as stopping a run
  'warn-outline': 'bg-transparent text-warn ring-1 ring-warn-edge ring-inset hover:bg-warn-soft',
};

const sizes: Record<ButtonSize, { text: string; icon: string }> = {
  sm: { text: 'px-2.5 py-1.5 text-label', icon: 'size-7' },
  md: { text: 'px-3.5 py-[9px] text-ui', icon: 'size-9' },
};

interface ButtonProps extends ComponentProps<'button'> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /** A square button holding only an icon. It needs an `aria-label`, since it has no text. */
  readonly iconOnly?: boolean;
}

/** A button's look, for a link that goes somewhere but must read as one of the buttons beside it. */
export const buttonClasses = (
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  iconOnly = false,
): string =>
  cx(
    'inline-flex items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap',
    // aria-disabled looks as disabled does but keeps the button focusable, for one that stays on
    // screen while its request is on its way
    'transition-colors disabled:cursor-not-allowed disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-40',
    variants[variant],
    // a square never gives up width to the row it sits in
    iconOnly ? cx(sizes[size].icon, 'flex-none') : sizes[size].text,
  );

export const Button = ({
  variant = 'primary',
  size = 'md',
  iconOnly = false,
  type = 'button',
  className,
  ...rest
}: ButtonProps): ReactElement => (
  <button type={type} className={cx(buttonClasses(variant, size, iconOnly), className)} {...rest} />
);
