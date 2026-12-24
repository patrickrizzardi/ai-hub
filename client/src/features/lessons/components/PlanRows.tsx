import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';

import { shortDate } from '../../plan/logic/labels';
import { wholeDaysSince } from '../logic/ledger';
import { agoWords, cardsWord, daysWord, lessonsWord } from '../logic/words';
import { AskAgainButtons, AskFailure, AskForReviewButton } from './AskControls';
import { useLessonsActions } from './lessonsContext';
import { PlanBody } from './PlanBody';
import { NoReviewPill, PlanStatePill, StuckPill, WritingPill } from './StatePill';

export const GroupHeader = ({
  title,
  count,
  countTone,
  what,
  folded,
  onFold,
  actions,
}: {
  readonly title: string;
  readonly count: number;
  readonly countTone: 'plain' | 'warn';
  readonly what: string;
  readonly folded: boolean;
  readonly onFold: () => void;
  readonly actions?: ReactNode;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-2 first:border-t-0">
    <button
      type="button"
      aria-expanded={!folded}
      className="inline-flex min-h-6 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 max-sm:min-h-11"
      onClick={onFold}
    >
      <span
        aria-hidden="true"
        className={cx(
          'inline-block w-2.5 text-dim transition-transform duration-[120ms] ease-out motion-reduce:transition-none',
          folded && '-rotate-90',
        )}
      >
        ▾
      </span>
      <h2 className="m-0 text-row leading-normal font-semibold text-fg">
        {title}{' '}
        <span
          className={cx(
            'rounded-chip px-[5px] py-[3px] font-mono text-micro leading-none font-medium',
            countTone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-surface-3 text-dim',
          )}
        >
          {count}
        </span>
      </h2>
    </button>
    {actions === undefined ? null : (
      <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
    )}
    <p className="m-0 basis-full text-label leading-normal text-dim sm:pr-[max(0px,calc(100%-80ch))]">
      {what}
    </p>
  </div>
);

const CompactRow = ({
  plan,
  meta,
  buttons,
  note,
  body,
}: {
  readonly plan: LessonReviewPlan;
  readonly meta: ReactNode;
  readonly buttons: ReactNode;
  readonly note?: ReactNode;
  readonly body?: ReactNode;
}): ReactElement => {
  const actions = useLessonsActions();
  const { id, title, projectId } = plan.plan;
  return (
    <div id={`plan-${id}`} className="@container border-t border-line first:border-t-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-3 py-2.5 @max-[620px]:grid-cols-1">
        <div>
          <h3 title={title} className="m-0 line-clamp-2 text-ui leading-[1.45] font-medium">
            <span className="mr-1.5 font-mono font-normal text-dim">plan #{id}</span>
            {title}
          </h3>
          <div className="mt-[3px] flex flex-wrap items-center gap-x-3 gap-y-1 text-small leading-normal text-dim">
            <span className="rounded-chip border border-line-strong px-1.5 py-0.5 text-prose">
              {actions.projectName(projectId)}
            </span>
            {meta}
          </div>
        </div>
        <div className="flex flex-nowrap items-center justify-end gap-2 @max-[620px]:flex-wrap @max-[620px]:justify-start">
          {buttons}
        </div>
        {note}
      </div>
      {body}
    </div>
  );
};

const Rows = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="@container rounded-control border border-line bg-surface">{children}</div>
);

const leaderName = (
  plan: LessonReviewPlan,
  agents: ReadonlyArray<{ readonly id: number; readonly name: string }> | undefined,
): string => {
  const { leaderAgentId } = plan.plan;
  return leaderAgentId === null
    ? 'no leader session'
    : (agents?.find((agent) => agent.id === leaderAgentId)?.name ?? 'a deleted agent');
};

export const StuckRows = ({
  plans,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
}): ReactElement => {
  const actions = useLessonsActions();
  return (
    <Rows>
      {plans.map((plan) => {
        const asked = plan.plan.aarStartedAt;
        return (
          <CompactRow
            key={plan.plan.id}
            plan={plan}
            meta={
              <>
                <StuckPill />
                {asked === null ? null : (
                  <span className="text-warn">
                    Asked {shortDate(asked)} · {daysWord(wholeDaysSince(asked, actions.nowMs))}, no
                    answer
                  </span>
                )}
                <span>{leaderName(plan, actions.agents)}</span>
                {plan.counts.total > 0 ? (
                  <span>{lessonsWord(plan.counts.total)}, decided</span>
                ) : null}
              </>
            }
            buttons={<AskAgainButtons plan={plan} />}
            note={<AskFailure plan={plan} verb="ask again" />}
          />
        );
      })}
    </Rows>
  );
};

export const WritingRows = ({
  plans,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
}): ReactElement => {
  const actions = useLessonsActions();
  return (
    <Rows>
      {plans.map((plan) => (
        <CompactRow
          key={plan.plan.id}
          plan={plan}
          meta={
            <>
              <WritingPill />
              <span>
                Asked{' '}
                {plan.plan.aarStartedAt === null
                  ? 'by the hub'
                  : agoWords(plan.plan.aarStartedAt, actions.nowMs)}{' '}
                · {leaderName(plan, actions.agents)}
              </span>
            </>
          }
          buttons={null}
        />
      ))}
    </Rows>
  );
};

export const NeverRows = ({
  plans,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
}): ReactElement => (
  <Rows>
    {plans.map((plan) => (
      <CompactRow
        key={plan.plan.id}
        plan={plan}
        meta={
          <>
            <NoReviewPill />
            <span>
              {plan.plan.skippedAt === null
                ? `Closed ${plan.plan.closedAt === null ? '' : shortDate(plan.plan.closedAt)}`
                : `Skipped by you, ${shortDate(plan.plan.skippedAt)}`}
            </span>
          </>
        }
        buttons={<AskForReviewButton plan={plan} />}
        note={<AskFailure plan={plan} verb="ask for a review" />}
      />
    ))}
  </Rows>
);

const decidedSummary = (plan: LessonReviewPlan): string => {
  const { carded, rejected, other, total } = plan.counts;
  if (total === 0) {
    return 'no lessons';
  }
  return [
    carded > 0 ? cardsWord(carded) : null,
    rejected > 0 ? `${rejected} rejected` : null,
    other > 0 ? `${other} sent or applied` : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
};

export const DoneRows = ({
  plans,
  opened,
  onToggle,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
  readonly opened: ReadonlySet<number>;
  readonly onToggle: (planId: number) => void;
}): ReactElement => (
  <Rows>
    {plans.map((plan) => {
      const open = opened.has(plan.plan.id);
      return (
        <CompactRow
          key={plan.plan.id}
          plan={plan}
          meta={
            <>
              <PlanStatePill plan={plan} />
              <span>{decidedSummary(plan)}</span>
            </>
          }
          buttons={
            plan.review === null && plan.counts.total === 0 ? null : (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={open}
                className="min-h-7 max-sm:min-h-10"
                onClick={() => onToggle(plan.plan.id)}
              >
                {open ? 'Close review' : 'Open review'}
                <span className="sr-only"> of plan #{plan.plan.id}</span>
              </Button>
            )
          }
          body={open ? <PlanBody plan={plan} show="all" /> : null}
        />
      );
    })}
  </Rows>
);
