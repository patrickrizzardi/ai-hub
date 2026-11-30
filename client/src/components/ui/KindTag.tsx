import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

export type Kind = 'change' | 'review' | 'approval' | 'lesson' | 'cleanup' | 'scheduled';

const kinds: Record<Kind, string> = {
  // a change request: the raised fill with a strong hairline, neutral because it asks for a verdict
  change: 'bg-hover text-fg ring-1 ring-line-strong ring-inset',
  // a review of work an agent did: cyan, as anything you can open and act on
  review: 'bg-acc-soft text-acc',
  // a card waiting on the owner's yes or no: amber, as anything that holds work up
  approval: 'bg-warn-soft text-warn',
  // a lesson an after action review learned: green, as the mockup draws it
  lesson: 'bg-ok-soft text-ok',
  // a notes cleanup an over-budget agent proposed: the consult violet, as the mockup draws it
  cleanup: 'bg-line-consult/15 text-[#cfb6ff]',
  // a scheduled job's report: the queued-card blue, the one kind colour not already taken
  scheduled: 'bg-st-queued/16 text-[#9db8f7]',
};

const kindWords: Record<Kind, string> = {
  change: 'change',
  review: 'review',
  approval: 'approval',
  lesson: 'lesson',
  cleanup: 'Notes cleanup',
  scheduled: 'Scheduled job',
};

/**
 * The inbox kind tag: what sort of item waits, in mono capitals, ahead of
 * the proposer on a list row and first among a detail's tags. The kind is the visible word.
 */
export const KindTag = ({
  kind,
  className,
}: {
  readonly kind: Kind;
  readonly className?: string;
}): ReactElement => (
  <span
    className={cx(
      'flex-none rounded-chip px-[5px] py-[3px] font-mono text-[10.5px] leading-none font-medium tracking-[0.04em] uppercase',
      kinds[kind],
      className,
    )}
  >
    {kindWords[kind]}
  </span>
);
