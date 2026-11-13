import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { cx } from '@/lib/cx';

import { shortDate } from '../../plan/logic/labels';
import type { PlanGroups } from '../logic/review';
import { reviewStateOf } from '../logic/review';
import { lessonsWord, needsWord } from '../logic/words';
import { dayTime, GroupHead, PlanNumber, ReviewPill } from './Atoms';

/*
 * The plans (docs/mockups/lessons-page-redesign.html), grouped by where each review stands: an
 * agent writing it, reviewed, open with lessons already, no review yet. A group with no plans is
 * left out. On a phone a strip over the list says how many lessons need the owner and opens them.
 */

/** How many lessons a plan wrote and how many need the owner. */
export interface PlanLessons {
  readonly total: number;
  readonly needs: number;
}

/** The row's second line: when it was asked or closed, then its lessons and how many need you. */
const MetaLine = ({
  plan,
  lessons,
  on,
}: {
  readonly plan: PlanReviewRow;
  readonly lessons: PlanLessons;
  readonly on: boolean;
}): ReactElement => {
  const state = reviewStateOf(plan);
  let when: string | null = null;
  if (state === 'waiting' && plan.aarStartedAt !== null) {
    when = `Asked ${dayTime(plan.aarStartedAt)}`;
  } else if (state === 'open') {
    when = 'Cards still open';
  } else if (state === 'none' && plan.closedAt !== null) {
    when = `Closed ${shortDate(plan.closedAt)}`;
  }
  let about: string | null = null;
  if (lessons.total > 0) {
    // after a "when" the lessons follow it on a comma, as the mockup draws "Cards still open · 1
    // lesson, needs you"; alone they split on a dot: "3 lessons · 2 need you"
    const split = when === null ? ' · ' : ', ';
    about = `${lessonsWord(lessons.total)}${split}${needsWord(lessons.needs, lessons.total)}`;
  } else if (state === 'clean' || state === 'troubled') {
    about = 'No lessons';
  }
  return (
    <span className={cx('col-span-full text-small leading-normal', on ? 'text-dim' : 'text-faint')}>
      {[when, about].filter((part) => part !== null).join(' · ')}
    </span>
  );
};

/** "5 lessons need you", and how they split: the phone's way into the Needs you filter. */
const NeedsStrip = ({
  decide,
  ready,
  to,
}: {
  readonly decide: number;
  readonly ready: number;
  readonly to: string;
}): ReactElement | null => {
  const total = decide + ready;
  if (total === 0) {
    return null;
  }
  return (
    <Link
      to={to}
      className="mx-4 mt-3 mb-1 hidden min-h-11 items-center gap-2.5 rounded-control bg-acc-tint px-3 py-3 text-fg no-underline ring-1 ring-acc-hair ring-inset max-[720px]:flex"
    >
      <span className="text-[18px] leading-none font-semibold text-acc-2">{total}</span>
      <span className="grid flex-1 text-ui leading-[1.35]">
        {total === 1 ? 'lesson needs you' : 'lessons need you'}
        <span className="text-small text-dim">
          {decide} to decide, {ready} ready to send
        </span>
      </span>
      <span aria-hidden="true" className="text-acc-2">
        ›
      </span>
    </Link>
  );
};

interface PlanListProps {
  readonly groups: PlanGroups;
  readonly picked: number | null;
  /** The name of the one project the list is filtered to; null when every project is shown. */
  readonly project: string | null;
  readonly lessonsOf: (planId: number) => PlanLessons;
  readonly needs: { readonly decide: number; readonly ready: number };
  /** Where the strip's link goes: the Needs you filter of All lessons. */
  readonly needsTo: string;
  readonly onPick: (planId: number) => void;
  readonly className?: string;
}

export const PlanList = ({
  groups,
  picked,
  project,
  lessonsOf,
  needs,
  needsTo,
  onPick,
  className,
}: PlanListProps): ReactElement => {
  const group = (title: string, plans: ReadonlyArray<PlanReviewRow>): ReactNode =>
    plans.length === 0 ? null : (
      <div key={title} role="group" aria-label={title}>
        <GroupHead count={plans.length} className="px-4 pt-3.5 pb-1.5 max-[720px]:px-5">
          {title}
        </GroupHead>
        {plans.map((plan) => {
          const on = plan.id === picked;
          const state = reviewStateOf(plan);
          return (
            <button
              key={plan.id}
              type="button"
              aria-current={on ? 'true' : undefined}
              onClick={() => onPick(plan.id)}
              className={cx(
                // on a phone the rows are inset and rounded, the open one a fill with no cyan edge
                'grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-1.5 border-0 border-l-2 px-4 py-2.5 text-left max-[720px]:mx-4 max-[720px]:min-h-11 max-[720px]:w-[calc(100%-32px)] max-[720px]:rounded-control max-[720px]:border-l-0 max-[720px]:px-2 max-[720px]:py-2.5',
                on ? 'border-acc bg-hover' : 'border-transparent bg-transparent hover:bg-surface-2',
              )}
            >
              <span
                className={cx(
                  'min-w-0 text-row leading-[1.3] font-medium',
                  // a plan with no review yet is the quietest row; the open one is the brightest
                  on && 'text-fg',
                  !on && state === 'none' && 'text-dim',
                  !on && state !== 'none' && 'text-prose',
                )}
              >
                <PlanNumber id={plan.id} className="mr-1.5 text-small font-normal" />
                {plan.title}
              </span>
              <ReviewPill state={state} />
              <MetaLine plan={plan} lessons={lessonsOf(plan.id)} on={on} />
            </button>
          );
        })}
      </div>
    );
  const empty =
    groups.writing.length +
      groups.reviewed.length +
      groups.openWithLessons.length +
      groups.notReviewed.length ===
    0;
  return (
    <nav
      aria-label="Plans"
      className={cx(
        'min-h-0 overflow-auto border-r border-line-solid bg-region pt-2 pb-6 max-[720px]:border-r-0',
        className,
      )}
    >
      <NeedsStrip decide={needs.decide} ready={needs.ready} to={needsTo} />
      {group('Agent writing review', groups.writing)}
      {group('Reviewed', groups.reviewed)}
      {group('Open plans with lessons', groups.openWithLessons)}
      {group('No review yet', groups.notReviewed)}
      {empty ? (
        <p className="m-0 px-4 pt-3.5 text-ui text-faint">
          {project === null
            ? 'No plan has finished, been reviewed or written a lesson yet.'
            : `No plan in ${project} has finished, been reviewed or written a lesson yet.`}
        </p>
      ) : null}
    </nav>
  );
};
