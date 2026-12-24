import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

import { useLessonsActions } from './lessonsContext';
import { Spin } from './Spin';

const buttonSize = 'min-h-7 max-sm:min-h-10';

export const AskAgainButtons = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  const actions = useLessonsActions();
  const { id } = plan.plan;
  if (actions.asking.has(id)) {
    return (
      <Button size="sm" variant="secondary" aria-disabled="true" className={buttonSize}>
        <Spin />
        Asking…
        <span className="sr-only"> for plan #{id}</span>
      </Button>
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        className={buttonSize}
        onClick={() => actions.askPlans([id])}
      >
        Ask again<span className="sr-only"> for plan #{id}</span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className={buttonSize}
        onClick={() => actions.skipPlans([id])}
      >
        Skip review<span className="sr-only"> of plan #{id}</span>
      </Button>
    </>
  );
};

export const AskForReviewButton = ({ plan }: { readonly plan: LessonReviewPlan }): ReactElement => {
  const actions = useLessonsActions();
  const { id } = plan.plan;
  if (actions.asking.has(id)) {
    return (
      <Button size="sm" variant="secondary" aria-disabled="true" className={buttonSize}>
        <Spin />
        Asking…
        <span className="sr-only"> for plan #{id}</span>
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="secondary"
      className={buttonSize}
      onClick={() => actions.askPlans([id])}
    >
      Ask for a review<span className="sr-only"> of plan #{id}</span>
    </Button>
  );
};

export const AskFailure = ({
  plan,
  verb,
}: {
  readonly plan: LessonReviewPlan;
  readonly verb: string;
}): ReactElement | null => {
  const reason = useLessonsActions().askFailures.get(plan.plan.id);
  if (reason === undefined) {
    return null;
  }
  return (
    <div
      role="alert"
      className="col-span-full grid grid-cols-[16px_minmax(0,1fr)] gap-2 rounded-control border border-crit-edge bg-crit-soft px-3 py-2.5 text-ui leading-[1.55] text-prose"
    >
      <span aria-hidden="true" className="text-crit">
        ✕
      </span>
      <p className="m-0 max-w-[80ch]">
        <b className="font-semibold">Couldn’t {verb}.</b> {reason}
      </p>
    </div>
  );
};
