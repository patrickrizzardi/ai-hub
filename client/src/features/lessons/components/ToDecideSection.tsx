import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';

import type { LessonShow } from '../logic/ledger';
import { checkStateOf } from '../logic/ledger';
import { toDecideOf } from '../logic/reviewsView';
import { useLessonsActions } from './lessonsContext';
import { PlanCard } from './PlanCard';

const emptyBox =
  'grid justify-items-start gap-2 rounded-control border border-dashed border-line-strong p-4 text-ui leading-normal text-prose';

export const ToDecideSection = ({
  plans,
  show,
  projectLabel,
  expanded,
  onToggle,
  onShowAll,
}: {
  readonly plans: ReadonlyArray<LessonReviewPlan>;
  readonly show: LessonShow;
  readonly projectLabel: string | null;
  readonly expanded: ReadonlySet<number>;
  readonly onToggle: (planId: number) => void;
  readonly onShowAll: () => void;
}): ReactElement => {
  const actions = useLessonsActions();
  const lessons = plans.flatMap((plan) => toDecideOf(plan));
  const selectedCount = lessons.filter((lesson) => actions.selected.has(lesson.id)).length;
  return (
    <section id="g-decide" aria-label="Lessons to decide" className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-2">
        <span className="inline-grid size-6 place-items-center max-sm:size-11">
          <Checkbox
            checked={checkStateOf(selectedCount, lessons.length)}
            disabled={lessons.length === 0}
            aria-label={`Select all ${lessons.length} lessons to decide in the plans shown`}
            className="max-sm:before:-inset-4"
            onCheckedChange={(on) =>
              actions.selectLessons(
                lessons.map((lesson) => lesson.id),
                on,
              )
            }
          />
        </span>
        <h2 className="m-0 text-row leading-normal font-semibold text-fg">
          Lessons to decide{' '}
          <span className="rounded-chip bg-surface-3 px-[5px] py-[3px] font-mono text-micro leading-none font-medium text-dim">
            {lessons.length}
          </span>
        </h2>
        <p className="m-0 basis-full text-label leading-normal text-dim sm:pr-[max(0px,calc(100%-80ch))]">
          Each plan’s after-action review, with its lessons beside the item they answer. Make card
          files a board card in the plan’s own project; reject archives the lesson with your reason.
          {lessons.length === 0
            ? ''
            : ` The box selects all ${lessons.length} here, across every plan shown.`}
        </p>
      </div>
      {plans.length === 0 ? (
        <div className={emptyBox}>
          <p className="m-0">
            <b className="font-semibold">Nothing to decide.</b> Every lesson{' '}
            {projectLabel === null ? '' : `in ${projectLabel} `}has a card or was rejected. New
            lessons arrive when a plan’s review is answered.
          </p>
          {show === 'decide' ? (
            <Button
              size="sm"
              variant="secondary"
              className="min-h-7 max-sm:min-h-10"
              onClick={onShowAll}
            >
              Show all lessons
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-3">
          {plans.map((plan) => (
            <PlanCard
              key={plan.plan.id}
              plan={plan}
              open={expanded.has(plan.plan.id)}
              onToggle={() => onToggle(plan.plan.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
};
