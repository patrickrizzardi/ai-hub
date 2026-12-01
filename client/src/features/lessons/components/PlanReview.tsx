import type { AarKind, CleanAnswers, TroubledAnswers } from '@shared/validation/Aar';
import { LESSONS_PER_PLAN } from '@shared/validation/Lesson';
import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { Agent } from '../../library/api/types';
import { Glyph } from '../../plan/components/Atoms';
import { usePlanPage } from '../../plan/api/queries';
import { shortDate } from '../../plan/logic/labels';
import { needsYou, reviewStateOf } from '../logic/review';
import { lessonsWord, needsWord } from '../logic/words';
import { clockTime, dayTime, None, PlanNumber, ReviewPill, WaitBox } from './Atoms';
import { LessonCard } from './LessonCard';
import { CardList } from './TabLayout';

/*
 * One plan's review (docs/mockups/lessons-page.html `.detail`, its bar and words from docs/mockups/lessons-page-redesign.html): its header, the leader's
 * answers with the record line each quote came from, then the lessons the review wrote. The answers
 * are read from the plan's page (GET /plans/:id) once there are any; the rest is the list's row.
 */

const numberWords = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** A stored source label without the square brackets a leader may have copied with it. */
const labelOf = (source: string): string => source.replace(/^\[|\]$/g, '').trim();

/** A quote from the plan's records and the label of the line it came from. */
const Evidence = ({
  quote,
  source,
  cause = false,
}: {
  readonly quote: string;
  readonly source: string;
  readonly cause?: boolean;
}): ReactElement => (
  <div className={cx('grid gap-[5px] border-l-2 py-0.5 pl-3', cause ? 'border-crit' : 'border-ok')}>
    <q className="font-mono text-label leading-[1.55] [overflow-wrap:anywhere] text-fg">{quote}</q>
    <small className="flex flex-wrap items-center gap-1.5 text-meta leading-none text-faint">
      From the record{' '}
      <span className="inline-flex flex-none items-center rounded-chip bg-acc-soft px-[5px] py-[3px] font-mono text-[10.5px] leading-none font-medium whitespace-nowrap text-acc-2">
        {labelOf(source)}
      </span>
    </small>
  </div>
);

const Item = ({
  what,
  children,
}: {
  readonly what: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <p className="m-0 text-body leading-normal text-fg">{what}</p>
    {children}
  </div>
);

const Prose = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 text-body leading-[1.6] whitespace-pre-wrap text-prose">{children}</p>
);

/** One question and its answer; on a phone the number moves into the heading. */
const Question = ({
  n,
  title,
  children,
}: {
  readonly n: number;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section
    aria-label={title}
    className="grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 gap-y-1 max-[720px]:grid-cols-1"
  >
    <span
      aria-hidden="true"
      className="grid size-[22px] place-items-center rounded-chip bg-surface-3 font-mono text-[11.5px] leading-none font-medium text-dim max-[720px]:hidden"
    >
      {n}
    </span>
    <h2 className="m-0 text-body leading-[22px] font-semibold text-fg">
      <span className="hidden font-mono font-medium text-faint max-[720px]:inline">{n}. </span>
      {title}
    </h2>
    <div className="col-start-2 grid gap-3 max-[720px]:col-start-1">{children}</div>
  </section>
);

const SubHead = ({ children }: { readonly children: string }): ReactElement => (
  <h3 className="m-0 text-micro font-semibold tracking-[0.04em] text-faint uppercase">
    {children}
  </h3>
);

const TroubledReview = ({ answers }: { readonly answers: TroubledAnswers }): ReactElement => (
  <>
    <Question n={1} title="What was supposed to happen?">
      <Prose>{answers.supposed}</Prose>
    </Question>
    <Question n={2} title="What happened?">
      <Prose>{answers.happened}</Prose>
    </Question>
    <Question n={3} title="Why was there a difference?">
      {answers.causes.map((cause) => (
        <Item key={`${cause.source}${cause.quote}`} what={cause.cause}>
          <Evidence quote={cause.quote} source={cause.source} cause />
        </Item>
      ))}
    </Question>
    <Question n={4} title="What should be sustained, and what improved?">
      <div className="grid gap-2">
        <SubHead>Keep</SubHead>
        {answers.sustain.length === 0 ? (
          <None>Nothing named.</None>
        ) : (
          answers.sustain.map((kept) => (
            <Item key={`${kept.source}${kept.quote}`} what={kept.item}>
              <Evidence quote={kept.quote} source={kept.source} />
            </Item>
          ))
        )}
      </div>
      <div className="grid gap-2">
        <SubHead>Change</SubHead>
        {answers.improve.length === 0 ? (
          <None>Nothing named.</None>
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
            {answers.improve.map((change) => (
              <li
                key={change}
                className="relative pl-3.5 text-body leading-normal text-prose before:absolute before:top-[9px] before:left-0.5 before:size-[5px] before:rounded-round before:bg-faint"
              >
                {change}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Question>
  </>
);

const CleanReview = ({ answers }: { readonly answers: CleanAnswers }): ReactElement => (
  <Question n={1} title="What went right, and why?">
    {answers.wentRight.map((right) => (
      <Item
        key={`${right.source}${right.quote}`}
        what={
          <>
            <b className="font-medium">{right.what}</b>{' '}
            <span className="text-dim">{right.why}</span>
          </>
        }
      >
        <Evidence quote={right.quote} source={right.source} />
      </Item>
    ))}
  </Question>
);

const KindLine = ({ kind }: { readonly kind: AarKind }): ReactElement =>
  kind === 'troubled' ? (
    <p className="m-0 text-label leading-normal text-dim">
      <b className="font-semibold text-crit">Troubled.</b> A card had a verifier fail, an
      escalation, a block or a time-box hit, so the leader answered the four questions.
    </p>
  ) : (
    <p className="m-0 text-label leading-normal text-dim">
      <b className="font-semibold text-ok">Clean.</b> Nothing failed, escalated, blocked or ran out
      of time, so the leader answered one question.
    </p>
  );

/** The answers, read from the plan's page; a plan answered with no page yet shows it is reading. */
const Answers = ({ plan }: { readonly plan: PlanReviewRow }): ReactElement | null => {
  const page = usePlanPage(plan);
  const aar = page.data?.aar ?? null;
  if (aar === null) {
    return (
      <p className="m-0 text-ui text-dim">
        {page.isError ? 'The review could not be read.' : 'Reading the review…'}
      </p>
    );
  }
  return 'wentRight' in aar.answers ? (
    <CleanReview answers={aar.answers} />
  ) : (
    <TroubledReview answers={aar.answers} />
  );
};

const LessonsPart = ({
  lessons,
  agents,
  planTitle,
}: {
  readonly lessons: ReadonlyArray<LessonView>;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly planTitle: (id: number) => string;
}): ReactElement => (
  <>
    <div className="flex flex-wrap items-baseline gap-2.5">
      <h2 className="m-0 text-body leading-[1.3] font-semibold text-fg">
        Lessons from this review
      </h2>
      <span className="text-label text-dim">
        {lessons.length}
        {lessons.some((lesson) => lesson.status === 'parked')
          ? ` · ${numberWords[LESSONS_PER_PLAN] ?? LESSONS_PER_PLAN} pending at most per plan, the rest parked`
          : null}
      </span>
    </div>
    {lessons.length === 0 ? (
      <p className="m-0 text-ui text-faint">
        No lessons recorded. A leader records none when the run went as planned.
      </p>
    ) : (
      <CardList>
        {lessons.map((lesson) => (
          <LessonCard key={lesson.id} lesson={lesson} agents={agents} planTitle={planTitle} />
        ))}
      </CardList>
    )}
  </>
);

interface PlanReviewProps {
  readonly plan: PlanReviewRow;
  readonly projectName: string;
  readonly lessons: ReadonlyArray<LessonView>;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly planTitle: (id: number) => string;
  readonly onBack: () => void;
}

/** The plan's title and state, who was asked and who answered, its lessons and its Plan tab. */
const ReviewHeader = ({
  plan,
  projectName,
  lessons,
  agents,
}: {
  readonly plan: PlanReviewRow;
  readonly projectName: string;
  readonly lessons: ReadonlyArray<LessonView>;
  readonly agents: ReadonlyArray<Agent> | undefined;
}): ReactElement => {
  const state = reviewStateOf(plan);
  const { aar } = plan;
  const leader =
    aar === null
      ? null
      : (agents?.find((agent) => agent.id === aar.submittedByAgentId)?.name ?? 'a deleted agent');
  return (
    <header className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="m-0 text-title font-semibold tracking-[-0.015em] text-fg">
          <PlanNumber id={plan.id} className="mr-2 font-medium" />
          {plan.title}
        </h1>
        <ReviewPill state={state} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-label leading-normal text-dim [&_b]:font-medium [&_b]:text-fg">
        <span>{projectName}</span>
        {plan.aarStartedAt === null ? null : (
          <span>
            Asked <b>{dayTime(plan.aarStartedAt)}</b>
          </span>
        )}
        {aar === null ? null : (
          <span>
            Answered by <b>{leader}</b> on <b>{dayTime(aar.submittedAt)}</b>
          </span>
        )}
        {state === 'none' ? <span>Every card done or cancelled</span> : null}
        {state === 'open' ? <span>Cards still open</span> : null}
        {lessons.length === 0 ? null : (
          <span>
            {lessonsWord(lessons.length)},{' '}
            {needsWord(lessons.filter(needsYou).length, lessons.length)}
          </span>
        )}
        <Link
          to={`/projects/${plan.projectId}/plan?item=plan-${plan.id}`}
          className="inline-flex items-center gap-[5px] whitespace-nowrap text-acc no-underline hover:text-acc-2"
        >
          Open in the Plan tab
          <Icon name="external" size={13} strokeWidth={1.8} />
        </Link>
      </div>
      {aar === null ? null : <KindLine kind={aar.kind} />}
    </header>
  );
};

/** What a plan with no answers yet says: asked and waiting, or never asked. */
const Unanswered = ({ plan }: { readonly plan: PlanReviewRow }): ReactElement | null => {
  const state = reviewStateOf(plan);
  if (state === 'waiting' && plan.aarStartedAt !== null) {
    return (
      <WaitBox>
        <p className="m-0">
          Every card is done or cancelled, so the hub sent the plan&apos;s leader the records and
          the questions on {shortDate(plan.aarStartedAt)} at {clockTime(plan.aarStartedAt)}. The
          answers show here once the leader submits them, with the quote behind each cause.
        </p>
        <p className="m-0 text-label text-dim">
          The hub asks once. If the leader never answers, the review stays unanswered; nothing asks
          again.
        </p>
      </WaitBox>
    );
  }
  if (state === 'open') {
    return (
      <WaitBox>
        <p className="m-0">
          No review yet. The hub asks the plan&apos;s leader for one once its last card is done or
          cancelled.
        </p>
      </WaitBox>
    );
  }
  if (state !== 'none') {
    return null;
  }
  return (
    <WaitBox>
      <p className="m-0">
        No review was asked for. The hub asks the planning session that made a plan, and this plan
        has none (its cards were filed by hand or by an agent outside a planning session), or it
        closed before reviews existed.
      </p>
    </WaitBox>
  );
};

/** Back to the list of plans; the list and one plan's review take turns on every screen. */
export const BackToPlans = ({ onBack }: { readonly onBack: () => void }): ReactElement => (
  <button
    type="button"
    onClick={onBack}
    className="inline-flex min-h-6 w-fit cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-dim hover:text-fg max-[720px]:min-h-10"
  >
    <Glyph name="back" />
    Plans
  </button>
);

export const PlanReview = ({
  plan,
  projectName,
  lessons,
  agents,
  planTitle,
  onBack,
}: PlanReviewProps): ReactElement => (
  <section
    aria-label={`Plan #${plan.id} review`}
    className="grid max-w-[920px] content-start gap-[22px] max-[720px]:gap-[18px]"
  >
    <BackToPlans onBack={onBack} />
    <ReviewHeader plan={plan} projectName={projectName} lessons={lessons} agents={agents} />
    <Unanswered plan={plan} />
    {plan.aar === null ? null : <Answers plan={plan} />}
    {plan.aar === null && lessons.length === 0 ? null : (
      <>
        <hr className="m-0 border-0 border-t border-line" />
        <LessonsPart lessons={lessons} agents={agents} planTitle={planTitle} />
      </>
    )}
  </section>
);
