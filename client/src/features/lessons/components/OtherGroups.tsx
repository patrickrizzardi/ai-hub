import type { LessonReviewsView, ReviewGroup } from '@shared/validation/LessonReview';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

import { useLessonsActions } from './lessonsContext';
import { DoneRows, GroupHeader, NeverRows, StuckRows, WritingRows } from './PlanRows';

const buttonSize = 'min-h-7 max-sm:min-h-10';

export const OtherGroups = ({
  groups,
  folds,
  onFold,
  openedDone,
  onToggleDone,
}: {
  readonly groups: LessonReviewsView['groups'];
  readonly folds: Readonly<Record<ReviewGroup, boolean>>;
  readonly onFold: (group: ReviewGroup) => void;
  readonly openedDone: ReadonlySet<number>;
  readonly onToggleDone: (planId: number) => void;
}): ReactElement => {
  const actions = useLessonsActions();
  const stuckIds = groups.reviewStuck.map((plan) => plan.plan.id);
  return (
    <>
      {groups.reviewStuck.length === 0 ? null : (
        <section id="g-stuck" aria-label="Review stuck" className="grid gap-3">
          <GroupHeader
            title="Review stuck"
            count={groups.reviewStuck.length}
            countTone="warn"
            what="The hub asked each plan’s leader for an after-action review more than a day ago and got no answer. Nothing asks again by itself. Ask again wakes the leader with the records once more; Skip closes the plan with no review."
            folded={folds.reviewStuck}
            onFold={() => onFold('reviewStuck')}
            actions={
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  className={buttonSize}
                  onClick={() => actions.askPlans(stuckIds)}
                >
                  Ask all {stuckIds.length} again
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={buttonSize}
                  onClick={() => actions.skipPlans(stuckIds)}
                >
                  Skip all
                </Button>
              </>
            }
          />
          {folds.reviewStuck ? null : <StuckRows plans={groups.reviewStuck} />}
        </section>
      )}
      {groups.reviewBeingWritten.length === 0 ? null : (
        <section id="g-writing" aria-label="Review being written" className="grid gap-3">
          <GroupHeader
            title="Review being written"
            count={groups.reviewBeingWritten.length}
            countTone="plain"
            what="The hub asked the plan’s leader under a day ago. The answer and its lessons appear above when it arrives."
            folded={folds.reviewBeingWritten}
            onFold={() => onFold('reviewBeingWritten')}
          />
          {folds.reviewBeingWritten ? null : <WritingRows plans={groups.reviewBeingWritten} />}
        </section>
      )}
      {groups.closedNeverReviewed.length === 0 ? null : (
        <section id="g-never" aria-label="Closed, never reviewed" className="grid gap-3">
          <GroupHeader
            title="Closed, never reviewed"
            count={groups.closedNeverReviewed.length}
            countTone="plain"
            what="Every card is done or cancelled and no review was asked for."
            folded={folds.closedNeverReviewed}
            onFold={() => onFold('closedNeverReviewed')}
          />
          {folds.closedNeverReviewed ? null : <NeverRows plans={groups.closedNeverReviewed} />}
        </section>
      )}
      {groups.allDecided.length === 0 ? null : (
        <section id="g-done" aria-label="All decided" className="grid gap-3">
          <GroupHeader
            title="All decided"
            count={groups.allDecided.length}
            countTone="plain"
            what="Reviewed, and every lesson has a card or was rejected."
            folded={folds.allDecided}
            onFold={() => onFold('allDecided')}
          />
          {folds.allDecided ? null : (
            <DoneRows plans={groups.allDecided} opened={openedDone} onToggle={onToggleDone} />
          )}
        </section>
      )}
    </>
  );
};
