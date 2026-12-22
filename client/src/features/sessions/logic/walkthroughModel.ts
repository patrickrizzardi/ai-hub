import type { PressView, Step, WalkthroughView } from '@shared/validation/Walkthrough';

import { formatClockTime } from '@/lib/duration';

export const clockOf = (iso: string | null): string =>
  iso === null || Number.isNaN(Date.parse(iso)) ? '' : formatClockTime(Date.parse(iso));

export const standingSteps = (view: WalkthroughView): ReadonlyArray<Step> =>
  view.steps.filter((step) => step.state !== 'removed');

export const currentStepOf = (view: WalkthroughView): Step | undefined =>
  view.steps.find((step) => step.state === 'current' || step.state === 'stuck');

export const waitingStepOf = (view: WalkthroughView): Step | undefined =>
  view.steps.find((step) => step.state === 'ahead');

export const stepLabelOf = (step: Step): string => step.key.toUpperCase();

export interface StepCounter {
  readonly number: string;
  readonly tail: string;
}

export const counterOf = (view: WalkthroughView, step: Step | undefined): StepCounter => {
  const standing = standingSteps(view);
  const total = standing.length;
  if (step === undefined) {
    return {
      number: String(standing.filter((held) => held.state !== 'ahead').length + 1),
      tail: ` of ${total}`,
    };
  }
  if (step.added !== null) {
    const position = standing.findIndex((held) => held.key === step.key) + 1;
    return { number: stepLabelOf(step), tail: ` · ${position} of ${total}` };
  }
  return { number: stepLabelOf(step), tail: ` of ${total}` };
};

export const counterWords = (view: WalkthroughView, step: Step | undefined): string => {
  const { number, tail } = counterOf(view, step);
  return `Step ${number}${tail}`;
};

export const nextStepOf = (view: WalkthroughView, step: Step): Step | undefined => {
  const position = view.steps.findIndex((held) => held.key === step.key);
  return view.steps.slice(position + 1).find((held) => held.state === 'ahead');
};

export const hasStepBefore = (view: WalkthroughView, step: Step): boolean => {
  const position = view.steps.findIndex((held) => held.key === step.key);
  return view.steps
    .slice(0, position)
    .some((held) => held.state === 'done' || held.state === 'skipped');
};

export const lastPressOf = (view: WalkthroughView): PressView | undefined =>
  [...view.presses].sort((left, right) => left.createdAt.localeCompare(right.createdAt)).at(-1);

export const pressOfStep = (view: WalkthroughView, step: Step): PressView | undefined =>
  [...view.presses]
    .filter((press) => press.stepKey === step.key && press.kind !== 'back')
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .at(-1);

export interface Outcomes {
  readonly done: number;
  readonly skipped: number;
  readonly added: number;
  readonly removed: number;
}

export const outcomesOf = (view: WalkthroughView): Outcomes => ({
  done: view.steps.filter((step) => step.state === 'done').length,
  skipped: view.steps.filter((step) => step.state === 'skipped').length,
  added: view.steps.filter((step) => step.added !== null).length,
  removed: view.steps.filter((step) => step.state === 'removed').length,
});

export const outcomeWords = (view: WalkthroughView): string =>
  Object.entries(outcomesOf(view))
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${count} ${name}`)
    .join(', ');

export const endedWords = (view: WalkthroughView): string => {
  const reached = view.steps.find((step) => step.state === 'current' || step.state === 'stuck');
  const where = reached === undefined ? '' : ` at ${counterWords(view, reached).toLowerCase()}`;
  return `ended${where}: ${view.endReason ?? 'no reason given'}`;
};

export const finishedStepWords = (step: Step): string => {
  const at = clockOf(step.resolvedAt ?? step.removed?.at ?? null);
  if (step.state === 'removed') {
    return `Removed ${at}`;
  }
  if (step.state === 'skipped') {
    return `Skipped ${at}`;
  }
  return step.answer === null ? `Done ${at}` : `Answered ${at}`;
};

export const answerWords = (step: Step): string | null => {
  if (step.answer === null) {
    return null;
  }
  const picked =
    step.answer.picked === null ? undefined : step.question?.options[step.answer.picked]?.label;
  const parts = [picked, step.answer.text === null ? undefined : `Other: ${step.answer.text}`];
  return parts.filter((part) => part !== undefined).join(', ');
};
