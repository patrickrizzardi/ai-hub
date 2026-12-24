import type { BoardPlanPageView } from '@shared/validation/Board';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { inBackground } from '@/lib/background';

import { usePlanPage } from '../../plan/api/queries';
import type { LessonShow } from '../logic/ledger';
import { visibleInPlan, wholeDaysSince } from '../logic/ledger';
import { agoWords, daysWord } from '../logic/words';
import { dayTime } from './Atoms';
import { AskAgainButtons, AskFailure, AskForReviewButton } from './AskControls';
import { useLessonsActions } from './lessonsContext';
import { LessonRow } from './LessonRow';
import { ReviewLedger, Section } from './ReviewLedger';

const PlainNote = ({
  children,
  actions,
}: {
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}): ReactElement => (
  <div className="grid grid-cols-[16px_minmax(0,1fr)] gap-2 rounded-control border border-line bg-surface-2 px-3 py-2.5 text-ui leading-[1.55] text-prose">
    <span
      aria-hidden="true"
      className="grid size-4 place-items-center rounded-round border border-line-strong font-mono text-[11px] leading-none font-semibold text-dim"
    >
      i
    </span>
    <div>
      <p className="m-0 max-w-[80ch]">{children}</p>
      {actions === undefined ? null : <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
    </div>
  </div>
);

const listedWords = 'Its lessons are listed here so they can be decided now.';

const StuckNote = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  const { nowMs } = useLessonsActions();
  const asked = plan.plan.aarStartedAt;
  return (
    <>
      <PlainNote actions={<AskAgainButtons plan={plan} />}>
        Review stuck.{' '}
        {asked === null
          ? ''
          : `Asked ${dayTime(asked)}, ${daysWord(wholeDaysSince(asked, nowMs))} with no answer. `}
        {listedWords}
      </PlainNote>
      <AskFailure plan={plan} verb="ask again" />
    </>
  );
};

const WritingNote = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  const { nowMs } = useLessonsActions();
  const asked = plan.plan.aarStartedAt;
  return (
    <PlainNote>
      Review being written.{' '}
      {asked === null ? '' : `The hub asked the plan’s leader ${agoWords(asked, nowMs)}. `}
      The answer appears here when it arrives. {listedWords}
    </PlainNote>
  );
};

const NeverNote = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => (
  <>
    <PlainNote actions={<AskForReviewButton plan={plan} />}>
      No review was asked for plan #{plan.plan.id}. {listedWords}
    </PlainNote>
    <AskFailure plan={plan} verb="ask for a review" />
  </>
);

const NoReviewNote = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  if (plan.plan.state === 'stuck') {
    return <StuckNote plan={plan} />;
  }
  if (plan.plan.state === 'beingWritten') {
    return <WritingNote plan={plan} />;
  }
  if (plan.plan.state === 'neverReviewed') {
    return <NeverNote plan={plan} />;
  }
  return (
    <PlainNote>
      No review yet: plan #{plan.plan.id} still has open cards. The hub asks its leader once the
      last card closes. {listedWords}
    </PlainNote>
  );
};

const Story = ({ aar }: { readonly aar: BoardPlanPageView['aar'] }): ReactElement | null => {
  if (aar === null || !('supposed' in aar.answers)) {
    return null;
  }
  return (
    <div className="grid grid-cols-1 gap-3 @min-[900px]:grid-cols-2">
      <div>
        <h4 className="m-0 mb-1 text-small leading-normal font-semibold text-dim">
          What was supposed to happen
        </h4>
        <p className="m-0 max-w-[72ch] text-ui leading-[1.6] text-prose">{aar.answers.supposed}</p>
      </div>
      <div>
        <h4 className="m-0 mb-1 text-small leading-normal font-semibold text-dim">What happened</h4>
        <p className="m-0 max-w-[72ch] text-ui leading-[1.6] text-prose">{aar.answers.happened}</p>
      </div>
    </div>
  );
};

const ReadFailure = ({ onRetry }: { readonly onRetry: () => void }): ReactElement => (
  <div
    role="alert"
    className="grid grid-cols-[16px_minmax(0,1fr)] gap-2 rounded-control border border-crit-edge bg-crit-soft px-3 py-2.5 text-ui leading-[1.55] text-prose"
  >
    <span aria-hidden="true" className="text-crit">
      ✕
    </span>
    <div>
      <p className="m-0 max-w-[80ch]">
        <b className="font-semibold">Couldn’t read this review.</b> The plan page didn’t answer. Its
        lessons are safe; the other plans are unaffected.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" className="min-h-7 max-sm:min-h-10" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  </div>
);

const Ledger = ({
  plan,
  show,
}: {
  readonly plan: LessonReviewPlan;
  readonly show: LessonShow;
}): ReactElement => {
  const unlinked = plan.unlinked.filter((lesson) => visibleInPlan(lesson, show));
  const sections = plan.review?.sections ?? [];
  return (
    <>
      {sections.map((section) => (
        <ReviewLedger key={section.kind} section={section} show={show} />
      ))}
      {unlinked.length === 0 ? null : (
        <Section
          title={plan.review === null ? 'Lessons with no review to sit in' : 'Not tied to an item'}
          count={plan.review === null ? null : unlinked.length}
        >
          {plan.review === null ? null : (
            <p className="m-0 mt-2 text-label leading-normal text-faint">
              The leader wrote these without naming the review item they answer.
            </p>
          )}
          <div className="grid gap-2 pt-2">
            {unlinked.map((lesson) => (
              <LessonRow key={lesson.id} lesson={lesson} />
            ))}
          </div>
        </Section>
      )}
    </>
  );
};

const TroubledBody = ({
  plan,
  show,
}: {
  readonly plan: LessonReviewPlan;
  readonly show: LessonShow;
}): ReactElement => {
  const page = usePlanPage(plan.plan);
  if (page.isError) {
    return <ReadFailure onRetry={() => inBackground(page.refetch())} />;
  }
  return (
    <>
      <Story aar={page.data?.aar ?? null} />
      <Ledger plan={plan} show={show} />
    </>
  );
};

export const PlanBody = ({
  plan,
  show,
}: {
  readonly plan: LessonReviewPlan;
  readonly show: LessonShow;
}): ReactElement => (
  <div className="grid gap-6 border-t border-line py-4 pr-3 pl-20 @max-[640px]:pl-3">
    {plan.review === null ? <NoReviewNote plan={plan} /> : null}
    {plan.review?.kind === 'troubled' ? (
      <TroubledBody plan={plan} show={show} />
    ) : (
      <Ledger plan={plan} show={show} />
    )}
  </div>
);
