import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { cx } from '@/lib/cx';

import { shortDate } from '../../plan/logic/labels';
import { checkStateOf, wholeDaysSince } from '../logic/ledger';
import { toDecideOf } from '../logic/reviewsView';
import { agoWords, cardsWord, daysWord } from '../logic/words';
import { dayTime } from './Atoms';
import { useLessonsActions } from './lessonsContext';
import { PlanBody } from './PlanBody';
import { PlanStatePill } from './StatePill';

const Who = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  const actions = useLessonsActions();
  const { aar, aarStartedAt, state } = plan.plan;
  if (aar !== null) {
    const leader =
      actions.agents?.find((agent) => agent.id === aar.submittedByAgentId)?.name ??
      'a deleted agent';
    return (
      <span>
        Answered by <b className="font-medium text-fg">{leader}</b>, {dayTime(aar.submittedAt)}
      </span>
    );
  }
  if (state === 'stuck' && aarStartedAt !== null) {
    return (
      <span className="text-warn">
        Asked {shortDate(aarStartedAt)} · {daysWord(wholeDaysSince(aarStartedAt, actions.nowMs))},
        no answer
      </span>
    );
  }
  if (state === 'beingWritten' && aarStartedAt !== null) {
    return <span>Asked {agoWords(aarStartedAt, actions.nowMs)}</span>;
  }
  if (state === 'neverReviewed') {
    return <span>Closed, never reviewed</span>;
  }
  return <span>Cards still open, no review yet</span>;
};

export const PlanCard = ({
  plan,
  open,
  onToggle,
}: {
  readonly plan: LessonReviewPlan;
  readonly open: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const actions = useLessonsActions();
  const { id, title, projectId } = plan.plan;
  const deciding = toDecideOf(plan);
  const selectedCount = deciding.filter((lesson) => actions.selected.has(lesson.id)).length;
  const busy = deciding.some((lesson) => actions.making.has(lesson.id));
  return (
    <article
      id={`plan-${id}`}
      aria-label={`Plan #${id} ${title}`}
      className="@container min-w-0 rounded-control border border-line bg-surface"
    >
      <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 px-3 py-2.5 max-sm:grid-cols-[auto_auto_minmax(0,1fr)] max-sm:gap-x-1.5">
        <span className="inline-grid size-6 place-items-center max-sm:size-11">
          <Checkbox
            checked={checkStateOf(selectedCount, deciding.length)}
            disabled={deciding.length === 0}
            aria-label={`Select the ${deciding.length} lessons to decide in plan #${id}`}
            className="max-sm:before:-inset-4"
            onCheckedChange={(on) =>
              actions.selectLessons(
                deciding.map((lesson) => lesson.id),
                on,
              )
            }
          />
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} plan #${id}`}
          className="grid size-6 cursor-pointer place-items-center border-0 bg-transparent p-0 text-dim max-sm:size-11"
          onClick={onToggle}
        >
          <span
            aria-hidden="true"
            className={cx(
              'inline-block w-2.5 transition-transform duration-[120ms] ease-out motion-reduce:transition-none',
              !open && '-rotate-90',
            )}
          >
            ▾
          </span>
        </button>
        <div className="grid min-w-0 cursor-pointer gap-1" onClick={onToggle}>
          <h3
            className={cx(
              'm-0 text-row leading-[1.45] font-medium text-fg',
              open ? 'block' : 'line-clamp-2',
            )}
          >
            <span className="mr-1.5 font-mono text-ui leading-normal font-normal text-dim">
              plan #{id}
            </span>
            {title}
          </h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small leading-normal text-dim">
            <span className="rounded-chip border border-line-strong px-1.5 py-0.5 text-prose">
              {actions.projectName(projectId)}
            </span>
            <PlanStatePill plan={plan} />
            <Who plan={plan} />
            <span>
              <b className="font-medium text-fg">{deciding.length}</b> to decide
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:col-span-full max-sm:justify-start">
          <Button
            size="sm"
            className="min-h-7 max-sm:min-h-10"
            disabled={busy || deciding.length === 0}
            onClick={() => actions.makeCards(deciding)}
          >
            Make {cardsWord(deciding.length)}
            <span className="sr-only"> from plan #{id}</span>
          </Button>
        </div>
      </div>
      {open ? <PlanBody plan={plan} show={actions.show} /> : null}
    </article>
  );
};
