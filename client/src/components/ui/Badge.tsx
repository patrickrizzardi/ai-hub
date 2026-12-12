import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type BadgeTone =
  'neutral' | 'strong' | 'accent' | 'teal' | 'observer' | 'ok' | 'warn' | 'crit' | 'outline';

const tones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-2 text-dim',
  // the brightest neutral: a raised fill and a stronger hairline, for what is set on purpose
  strong: 'bg-hover text-fg ring-1 ring-line-strong ring-inset',
  accent: 'bg-acc-soft text-acc',
  teal: 'bg-transparent text-acc-2',
  // an observer: the teal of the observe line, with its edge
  observer: 'bg-lane-teal/12 text-lane-teal ring-1 ring-lane-teal/45 ring-inset',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  crit: 'bg-crit-soft text-crit',
  outline: 'bg-transparent text-faint ring-1 ring-line-solid ring-inset',
};

interface BadgeProps extends ComponentProps<'span'> {
  readonly tone?: BadgeTone;
  /** `sm` is the small tag inside a row; `md` is a standalone chip. */
  readonly size?: 'sm' | 'md';
  /** Numbers, globs and other code-like values set in the mono face. */
  readonly mono?: boolean;
}

/** A chip: 2px corners, never a pill. */
export const Badge = ({
  tone = 'neutral',
  size = 'md',
  mono = false,
  className,
  ...rest
}: BadgeProps): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-1.5 rounded-chip font-medium whitespace-nowrap',
      size === 'md'
        ? 'px-[9px] py-[5px] text-small leading-none'
        : 'px-1.5 py-[3px] text-micro leading-none',
      mono && 'font-mono',
      tones[tone],
      className,
    )}
    {...rest}
  />
);
