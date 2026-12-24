import type { LessonView } from '@shared/validation/Lesson';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

type PillTone = 'troubled' | 'clean' | 'stuck' | 'writing' | 'quiet';

const toneClasses: Record<PillTone, string> = {
  troubled: 'bg-crit-soft text-crit',
  clean: 'bg-ok-soft text-ok',
  stuck: 'bg-warn-soft text-warn',
  writing: 'bg-acc-soft text-acc',
  quiet: 'bg-surface-3 text-dim',
};

const StatePill = ({
  tone,
  children,
}: {
  readonly tone: PillTone;
  readonly children: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex items-center gap-[5px] rounded-chip px-1.5 py-[3px] text-small leading-none font-medium',
      toneClasses[tone],
    )}
  >
    <span
      aria-hidden="true"
      className={cx('size-1.5 bg-current', tone === 'stuck' ? 'rotate-45' : 'rounded-round')}
    />
    {children}
  </span>
);

const stateLooks: Record<LessonReviewPlan['plan']['state'], { tone: PillTone; label: string }> = {
  stuck: { tone: 'stuck', label: 'review stuck' },
  beingWritten: { tone: 'writing', label: 'review being written' },
  neverReviewed: { tone: 'quiet', label: 'no review' },
  running: { tone: 'quiet', label: 'still running' },
  reviewed: { tone: 'quiet', label: 'reviewed' },
};

export const PlanStatePill = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  if (plan.review !== null) {
    return <StatePill tone={plan.review.kind}>{plan.review.kind}</StatePill>;
  }
  const look = stateLooks[plan.plan.state];
  return <StatePill tone={look.tone}>{look.label}</StatePill>;
};

export const StuckPill = (): ReactElement => <StatePill tone="stuck">stuck</StatePill>;

export const WritingPill = (): ReactElement => <StatePill tone="writing">writing</StatePill>;

export const NoReviewPill = (): ReactElement => <StatePill tone="quiet">no review</StatePill>;

const chipClasses =
  'inline-flex items-center gap-1 rounded-chip px-1.5 py-0.5 text-small leading-[1.3]';

export const LessonStatusChip = ({
  lesson,
  projectName,
}: {
  readonly lesson: LessonView;
  readonly projectName: string | null;
}): ReactElement | null => {
  if (lesson.cardTaskId !== null) {
    return (
      <span className={cx(chipClasses, 'bg-ok-soft text-ok')}>
        <span aria-hidden="true">✓</span>
        Card #{lesson.cardTaskId}
        {projectName === null ? null : ` · ${projectName}`}
      </span>
    );
  }
  if (lesson.status === 'archived') {
    return (
      <span className={cx(chipClasses, 'bg-surface-3 text-dim')}>
        <span aria-hidden="true">✕</span>
        {lesson.reopensTo === null ? 'Archived' : 'Rejected'}
      </span>
    );
  }
  if (lesson.toDecide && lesson.status === 'parked') {
    return <span className={cx(chipClasses, 'bg-surface-3 text-dim')}>parked</span>;
  }
  if (lesson.toDecide && lesson.status === 'approved') {
    return <span className={cx(chipClasses, 'bg-warn-soft text-warn')}>approved, no card yet</span>;
  }
  if (lesson.status === 'applied') {
    return <span className={cx(chipClasses, 'bg-surface-3 text-dim')}>Applied</span>;
  }
  if (lesson.status === 'approved') {
    return <span className={cx(chipClasses, 'bg-surface-3 text-dim')}>Sent to an agent</span>;
  }
  return null;
};
