import type { ComponentProps, ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type BadgeTone =
  'neutral' | 'strong' | 'accent' | 'teal' | 'observer' | 'ok' | 'warn' | 'crit' | 'outline';

const tones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-2 text-dim',
  strong: 'bg-hover text-fg ring-1 ring-line-strong ring-inset',
  accent: 'bg-acc-soft text-acc',
  teal: 'bg-transparent text-acc-2',
  observer: 'bg-lane-teal/12 text-lane-teal ring-1 ring-lane-teal/45 ring-inset',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  crit: 'bg-crit-soft text-crit',
  outline: 'bg-transparent text-faint ring-1 ring-line-solid ring-inset',
};

interface BadgeProps extends ComponentProps<'span'> {
  readonly tone?: BadgeTone;
  readonly size?: 'sm' | 'md';
  readonly mono?: boolean;
}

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
