import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import type { Lane, LaneTone } from '../logic/lanes';

/**
 * The lane colour's classes, written out whole so Tailwind finds them: text and badge edge, the
 * strip's 3px top edge, and a meter bar. Lane colours mark worktrees only, never actions or status.
 */
export const laneClasses: Record<
  LaneTone,
  { readonly text: string; readonly edge: string; readonly top: string; readonly bar: string }
> = {
  you: {
    text: 'text-lane-you',
    edge: 'border-lane-you',
    top: 'border-t-lane-you',
    bar: 'bg-lane-you',
  },
  blue: {
    text: 'text-lane-blue',
    edge: 'border-lane-blue',
    top: 'border-t-lane-blue',
    bar: 'bg-lane-blue',
  },
  violet: {
    text: 'text-lane-violet',
    edge: 'border-lane-violet',
    top: 'border-t-lane-violet',
    bar: 'bg-lane-violet',
  },
  orange: {
    text: 'text-lane-orange',
    edge: 'border-lane-orange',
    top: 'border-t-lane-orange',
    bar: 'bg-lane-orange',
  },
  teal: {
    text: 'text-lane-teal',
    edge: 'border-lane-teal',
    top: 'border-t-lane-teal',
    bar: 'bg-lane-teal',
  },
  rose: {
    text: 'text-lane-rose',
    edge: 'border-lane-rose',
    top: 'border-t-lane-rose',
    bar: 'bg-lane-rose',
  },
  gold: {
    text: 'text-lane-gold',
    edge: 'border-lane-gold',
    top: 'border-t-lane-gold',
    bar: 'bg-lane-gold',
  },
};

/** A worktree's two-letter monogram in its lane colour: the same on the strip, the dock's tabs and a pinned question. */
export const LaneBadge = ({
  lane,
  size = 'sm',
  className,
}: {
  readonly lane: Lane;
  /** `lg` is the tall strip's 34px square; `sm` a 22px tag. */
  readonly size?: 'sm' | 'lg';
  readonly className?: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-grid flex-none place-items-center rounded-chip border bg-surface-3 font-mono font-semibold tabular-nums',
      size === 'lg' ? 'size-[34px] min-w-[34px] text-small' : 'h-[22px] min-w-7 px-1 text-micro',
      laneClasses[lane.tone].edge,
      laneClasses[lane.tone].text,
      className,
    )}
  >
    {lane.monogram}
  </span>
);
