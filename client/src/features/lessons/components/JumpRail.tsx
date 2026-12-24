import type { LessonReviewPlan, LessonReviewsView } from '@shared/validation/LessonReview';
import type { ReactElement, ReactNode } from 'react';

import { oldestStuckDays } from '../logic/ledger';
import { daysWord } from '../logic/words';

const railLink =
  'grid min-h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-control p-1.5 text-label text-prose no-underline hover:bg-surface-2 hover:text-fg';

const RailHeading = ({
  title,
  count,
}: {
  readonly title: string;
  readonly count: number;
}): ReactElement => (
  <h3 className="mx-1.5 mt-3.5 mb-1.5 flex justify-between text-small leading-normal font-semibold text-dim">
    {title} <span className="font-mono">{count}</span>
  </h3>
);

const PlanLinks = ({
  plans,
  counts,
  onJump,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
  readonly counts: boolean;
  readonly onJump: (planId: number) => void;
}): ReactNode =>
  plans.map((plan) => (
    <a
      key={plan.plan.id}
      href={`#plan-${plan.plan.id}`}
      title={`#${plan.plan.id} ${plan.plan.title}`}
      className={railLink}
      onClick={(event) => {
        event.preventDefault();
        onJump(plan.plan.id);
      }}
    >
      <span className="truncate">
        #{plan.plan.id} {plan.plan.title}
      </span>
      <span className="font-mono text-micro leading-normal text-dim">
        {counts ? plan.counts.toDecide : ''}
      </span>
    </a>
  ));

const railClass = 'hidden overflow-auto border-r border-line-solid bg-rail px-3 py-4 xl:block';

export const RailSkeleton = (): ReactElement => (
  <nav aria-label="Jump to a plan" aria-busy="true" className={railClass}>
    <h3 className="mx-1.5 mt-3.5 mb-1.5 flex justify-between text-small leading-normal font-semibold text-dim">
      Plans
    </h3>
    {[0, 1, 2, 3].map((position) => (
      <div key={position} className="mx-1.5 my-2.5 h-3 w-4/5 rounded-chip bg-surface-2" />
    ))}
  </nav>
);

export const RailLayout = ({
  rail,
  children,
}: {
  readonly rail: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid min-h-0 flex-1 xl:grid-cols-[clamp(232px,14vw,300px)_minmax(0,1fr)]">
    {rail}
    {children}
  </div>
);

export const JumpRail = ({
  groups,
  nowMs,
  onJump,
  onJumpStuck,
}: {
  readonly groups: LessonReviewsView['groups'];
  readonly nowMs: number;
  readonly onJump: (planId: number) => void;
  readonly onJumpStuck: () => void;
}): ReactElement => (
  <nav aria-label="Jump to a plan" className={railClass}>
    <RailHeading title="To decide" count={groups.toDecide.length} />
    {groups.toDecide.length === 0 ? (
      <p className="mx-1.5 my-0 text-label leading-normal text-faint">Nothing to decide.</p>
    ) : (
      <PlanLinks plans={groups.toDecide} counts onJump={onJump} />
    )}
    {groups.reviewStuck.length === 0 ? null : (
      <>
        <RailHeading title="Review stuck" count={groups.reviewStuck.length} />
        <a
          href="#g-stuck"
          className={railLink}
          onClick={(event) => {
            event.preventDefault();
            onJumpStuck();
          }}
        >
          <span className="truncate text-warn">
            ◆ {groups.reviewStuck.length} plans, oldest{' '}
            {daysWord(oldestStuckDays(groups.reviewStuck, nowMs))}
          </span>
        </a>
      </>
    )}
    {groups.reviewBeingWritten.length === 0 ? null : (
      <>
        <RailHeading title="Being written" count={groups.reviewBeingWritten.length} />
        <PlanLinks plans={groups.reviewBeingWritten} counts={false} onJump={onJump} />
      </>
    )}
    {groups.closedNeverReviewed.length === 0 ? null : (
      <RailHeading title="Never reviewed" count={groups.closedNeverReviewed.length} />
    )}
    {groups.allDecided.length === 0 ? null : (
      <RailHeading title="All decided" count={groups.allDecided.length} />
    )}
  </nav>
);
