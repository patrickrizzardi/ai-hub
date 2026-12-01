import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';

import { shortDate } from '../../plan/logic/labels';
import type { PlanGroups } from '../logic/review';
import { reviewStateOf } from '../logic/review';
import { lessonsWord, needsWord } from '../logic/words';
import { dayTime, GroupHead, None, PlanNumber, ReviewPill } from './Atoms';
import { CardFooter, CardHead, cardActionButton, CardShell } from './CardParts';
import { CardList, TabSection } from './TabLayout';

/*
 * The plans (docs/mockups/lessons-page-redesign.html), grouped by where each review stands: an
 * agent writing it, reviewed, open with lessons already, no review yet. A group with no plans is
 * left out. Each plan is a card, drawn as the Hub suggestions tab draws its own: title and review
 * pill, its lessons as the byline, Open review where the buttons go. On a phone a strip over the list
 * says how many lessons need the owner and opens them.
 */

/** How many lessons a plan wrote and how many need the owner. */
export interface PlanLessons {
  readonly total: number;
  readonly needs: number;
}

/** The card's byline: when it was asked or closed, then its lessons and how many need you. */
const MetaLine = ({
  plan,
  lessons,
}: {
  readonly plan: PlanReviewRow;
  readonly lessons: PlanLessons;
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
  return <>{[when, about].filter((part) => part !== null).join(' · ')}</>;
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
      className="hidden min-h-11 items-center gap-2.5 rounded-control bg-acc-tint px-3 py-3 text-fg no-underline ring-1 ring-acc-hair ring-inset max-[720px]:flex"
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
  /** The name of the one project the list is filtered to; null when every project is shown. */
  readonly project: string | null;
  readonly lessonsOf: (planId: number) => PlanLessons;
  readonly needs: { readonly decide: number; readonly ready: number };
  /** Where the strip's link goes: the Needs you filter of All lessons. */
  readonly needsTo: string;
  readonly onPick: (planId: number) => void;
}

export const PlanList = ({
  groups,
  project,
  lessonsOf,
  needs,
  needsTo,
  onPick,
}: PlanListProps): ReactElement => {
  const group = (title: string, plans: ReadonlyArray<PlanReviewRow>): ReactNode =>
    plans.length === 0 ? null : (
      <div key={title} role="group" aria-label={title} className="grid gap-2.5">
        <GroupHead count={plans.length}>{title}</GroupHead>
        <CardList>
          {plans.map((plan) => {
            const state = reviewStateOf(plan);
            return (
              <CardShell key={plan.id} label={`Plan #${plan.id} ${plan.title}`}>
                <CardHead
                  title={
                    <>
                      <PlanNumber id={plan.id} className="mr-1.5 font-normal" />
                      {plan.title}
                    </>
                  }
                  pill={<ReviewPill state={state} />}
                />
                <CardFooter byline={<MetaLine plan={plan} lessons={lessonsOf(plan.id)} />}>
                  <Button
                    size="sm"
                    variant="secondary"
                    className={cardActionButton}
                    aria-label={`Open review of #${plan.id} ${plan.title}`}
                    onClick={() => onPick(plan.id)}
                  >
                    Open review
                  </Button>
                </CardFooter>
              </CardShell>
            );
          })}
        </CardList>
      </div>
    );
  const empty =
    groups.writing.length +
      groups.reviewed.length +
      groups.openWithLessons.length +
      groups.notReviewed.length ===
    0;
  return (
    <TabSection label="Plans">
      <NeedsStrip decide={needs.decide} ready={needs.ready} to={needsTo} />
      {group('Agent writing review', groups.writing)}
      {group('Reviewed', groups.reviewed)}
      {group('Open plans with lessons', groups.openWithLessons)}
      {group('No review yet', groups.notReviewed)}
      {empty ? (
        <None>
          {project === null
            ? 'No plan has finished, been reviewed or written a lesson yet.'
            : `No plan in ${project} has finished, been reviewed or written a lesson yet.`}
        </None>
      ) : null}
    </TabSection>
  );
};
