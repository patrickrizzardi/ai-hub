import type { CSSProperties, ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { LessonState, ReviewState } from '../logic/review';

/* The small pieces of the Lessons page (docs/mockups/lessons-page-redesign.html): its pills and headings. */

export interface Look {
  readonly label: string;
  /** The colour the pill's dot and tint are drawn in. */
  readonly colour: string;
  /** The text a step down, for a state that is over or never began. */
  readonly dim?: boolean;
  /** The end of the label a phone leaves off: "Agent writing" for "Agent writing review". */
  readonly tail?: string;
  readonly pulse?: boolean;
}

const reviewLooks: Record<ReviewState, Look> = {
  troubled: { label: 'Troubled', colour: 'var(--color-crit)' },
  clean: { label: 'Clean', colour: 'var(--color-ok)' },
  // the plan's leader is always an agent, never the owner
  waiting: {
    label: 'Agent writing',
    tail: ' review',
    colour: 'var(--color-st-in-progress)',
    pulse: true,
  },
  open: { label: 'In progress', colour: 'var(--color-st-backlog)', dim: true },
  none: { label: 'No review yet', colour: 'var(--color-st-cancelled)', dim: true },
};

// an approved lesson is Ready to send until it goes to an agent, then Sent
const lessonLooks: Record<LessonState, Look> = {
  pending: { label: 'Needs a decision', colour: 'var(--color-st-needs-review)' },
  ready: { label: 'Ready to send', colour: 'var(--color-st-queued)' },
  sent: { label: 'Sent, waiting on the agent', colour: 'var(--color-st-in-progress)' },
  parked: { label: 'Parked', colour: 'var(--color-st-parked)' },
  applied: { label: 'Applied', colour: 'var(--color-st-done)' },
  archived: { label: 'Archived', colour: 'var(--color-st-cancelled)', dim: true },
};

/** A tinted chip with its dot, as the board draws a card's status. */
export const Pill = ({ look }: { readonly look: Look }): ReactElement => (
  <span
    style={{ '--c': look.colour } as CSSProperties}
    className={cx(
      'inline-flex flex-none items-center gap-[5px] rounded-chip py-1 pr-[7px] pl-1.5 text-micro leading-none font-medium whitespace-nowrap',
      look.dim === true
        ? 'bg-[color-mix(in_srgb,var(--c)_30%,transparent)] text-dim'
        : 'bg-[color-mix(in_srgb,var(--c)_13%,transparent)] text-(--c)',
    )}
  >
    <span
      aria-hidden="true"
      className={cx('size-1.5 rounded-round bg-(--c)', look.pulse === true && 'animate-pulse-dot')}
    />
    {look.label}
    {look.tail === undefined ? null : <span className="max-[720px]:hidden">{look.tail}</span>}
  </span>
);

export const ReviewPill = ({ state }: { readonly state: ReviewState }): ReactElement => (
  <Pill look={reviewLooks[state]} />
);

export const LessonPill = ({ state }: { readonly state: LessonState }): ReactElement => (
  <Pill look={lessonLooks[state]} />
);

/** The small caps heading over a group of rows, with its count. */
export const GroupHead = ({
  count,
  className,
  children,
}: {
  readonly count: number;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    className={cx(
      'flex items-baseline gap-2 text-micro font-semibold tracking-[0.04em] text-faint uppercase',
      className,
    )}
  >
    {children}
    <em className="font-mono font-medium tracking-normal not-italic">{count}</em>
  </div>
);

/** A plan's number as the page sets it, before its title: "plan #212". */
export const PlanNumber = ({
  id,
  className,
}: {
  readonly id: number;
  readonly className?: string;
}): ReactElement => <span className={cx('font-mono text-dim', className)}>plan #{id}</span>;

const dayTimeWords = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** "4 Nov, 18:31". */
export const dayTime = (iso: string): string => dayTimeWords.format(new Date(iso));

const clockWords = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "18:31". */
export const clockTime = (iso: string): string => clockWords.format(new Date(iso));

/** The quieter line a part holds when it has nothing: "Nothing named." */
export const None = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <p className="m-0 text-ui text-faint">{children}</p>
);

/** A boxed note on a plan whose review has not been answered. */
export const WaitBox = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="grid gap-2.5 rounded-control bg-surface px-[18px] py-4 text-[13.5px] leading-[1.55] text-prose ring-1 ring-line ring-inset">
    {children}
  </div>
);
