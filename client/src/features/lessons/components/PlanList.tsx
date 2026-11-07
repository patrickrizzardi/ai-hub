import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { shortDate } from '../../plan/logic/labels';
import type { PlanGroups } from '../logic/review';
import { reviewStateOf } from '../logic/review';
import { dayTime, GroupHead, PlanNumber, ReviewPill } from './Atoms';

/*
 * The finished plans (docs/mockups/lessons-page.html `.plist`), grouped by where each review stands:
 * in progress, reviewed, not reviewed. A group with no plans is left out.
 */

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The row's second line: its project, when it was asked, answered or closed, its lessons. */
const MetaLine = ({
  plan,
  project,
  lessons,
}: {
  readonly plan: PlanReviewRow;
  readonly project: string;
  readonly lessons: number;
}): ReactElement => {
  const state = reviewStateOf(plan);
  let when: string | null = null;
  if (plan.aar !== null) {
    when = `answered ${shortDate(plan.aar.submittedAt)}`;
  } else if (plan.aarStartedAt !== null) {
    when = `asked ${dayTime(plan.aarStartedAt)}`;
  } else if (plan.closedAt !== null) {
    when = `last card closed ${shortDate(plan.closedAt)}`;
  }
  const reviewed = state === 'clean' || state === 'troubled';
  return (
    <span className="col-span-full flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-small leading-normal text-dim">
      <span>{project}</span>
      {when === null ? null : <span>{when}</span>}
      {lessons > 0 ? <span className="text-fg">{plural(lessons, 'lesson')}</span> : null}
      {lessons === 0 && reviewed ? <span>no lessons</span> : null}
    </span>
  );
};

interface PlanListProps {
  readonly groups: PlanGroups;
  readonly picked: number | null;
  readonly projectName: (projectId: number | null) => string;
  readonly lessonCount: (planId: number) => number;
  readonly onPick: (planId: number) => void;
  readonly className?: string;
}

export const PlanList = ({
  groups,
  picked,
  projectName,
  lessonCount,
  onPick,
  className,
}: PlanListProps): ReactElement => {
  const group = (title: string, plans: ReadonlyArray<PlanReviewRow>): ReactNode =>
    plans.length === 0 ? null : (
      <div key={title} role="group" aria-label={title}>
        <GroupHead count={plans.length} className="px-4 pt-3.5 pb-1.5">
          {title}
        </GroupHead>
        {plans.map((plan) => {
          const on = plan.id === picked;
          return (
            <button
              key={plan.id}
              type="button"
              aria-current={on ? 'true' : undefined}
              onClick={() => onPick(plan.id)}
              className={cx(
                'grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-1.5 border-0 border-l-2 px-4 py-2.5 text-left max-[720px]:min-h-14 max-[720px]:px-3.5 max-[720px]:py-3',
                on ? 'border-acc bg-hover' : 'border-transparent bg-transparent hover:bg-surface-2',
              )}
            >
              <span className="min-w-0 text-row leading-[1.3] font-medium text-fg">
                <PlanNumber id={plan.id} className="mr-1.5 text-small font-normal" />
                {plan.title}
              </span>
              <ReviewPill state={reviewStateOf(plan)} />
              <MetaLine
                plan={plan}
                project={projectName(plan.projectId)}
                lessons={lessonCount(plan.id)}
              />
            </button>
          );
        })}
      </div>
    );
  const empty =
    groups.inProgress.length + groups.reviewed.length + groups.notReviewed.length === 0;
  return (
    <nav
      aria-label="Finished plans"
      className={cx(
        'min-h-0 overflow-auto border-r border-line-solid bg-region pt-2 pb-6 max-[720px]:border-r-0',
        className,
      )}
    >
      {group('Review in progress', groups.inProgress)}
      {group('Reviewed', groups.reviewed)}
      {group('Not reviewed', groups.notReviewed)}
      {empty ? (
        <p className="m-0 px-4 pt-3.5 text-ui text-faint">No finished plans in this project.</p>
      ) : null}
    </nav>
  );
};
