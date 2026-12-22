import type { Step } from '../../../../shared/validation/Walkthrough';
import { standingSteps } from './rules';
import type { PressResult, Walkthrough } from './rules';

const stepWords = (walkthrough: Walkthrough, step: Step): string =>
  `step ${step.key} of ${standingSteps(walkthrough).length} (“${step.title}”)`;

const walkthroughWords = (walkthrough: Walkthrough): string =>
  `of the walkthrough “${walkthrough.title}”`;

const optionWords = (step: Step, press: PressResult): string => {
  const { answer } = press;
  if (answer === null) return '';
  if (answer.picked === null) return `their own words: ${answer.text ?? ''}`;
  const option = step.question?.options[answer.picked];
  return `option ${answer.picked + 1}, “${option?.label ?? ''}”`;
};

const whatHappened = (before: Walkthrough, step: Step, press: PressResult): string => {
  const at = `${stepWords(before, step)} ${walkthroughWords(before)}`;
  if (press.kind === 'back') {
    return `The owner pressed Back on ${at}: they want to redo the step before it.`;
  }
  if (press.kind === 'skip') return `The owner skipped ${at}.`;
  if (press.kind === 'answer') {
    return `The owner answered the question on ${at}: ${optionWords(step, press)}.`;
  }
  return `The owner pressed Done on ${at}.`;
};

const whatShows = (after: Walkthrough, press: PressResult): string => {
  if (press.finished) return 'That was the last step: the walkthrough is finished.';
  if (press.waiting) {
    return 'No step is showing: the next one is yours to pick. Call stepper with action show, or end the walkthrough.';
  }
  const next = after.steps.find((step) => step.key === press.nextKey);
  return next === undefined
    ? ''
    : `Step ${next.key} (“${next.title}”) is showing now, so nothing is blocked on you.`;
};

export const pressText = (before: Walkthrough, after: Walkthrough, press: PressResult): string => {
  const step = before.steps.find((candidate) => candidate.key === press.stepKey);
  if (step === undefined) return '';
  return `${whatHappened(before, step, press)} ${whatShows(after, press)}`;
};

export const stuckText = (walkthrough: Walkthrough, step: Step, words: string): string => {
  const head = `The owner is stuck on ${stepWords(walkthrough, step)} ${walkthroughWords(walkthrough)}`;
  return words.trim() === '' ? `${head}.` : `${head}: ${words}`;
};

const MARKS: Record<Step['state'], string> = {
  ahead: '·',
  current: '▶',
  stuck: '? stuck',
  done: '✓',
  skipped: '↷',
  removed: '✕',
};

export const stateText = (walkthrough: Walkthrough): string => {
  const lines = walkthrough.steps.map((step) => {
    const next = step.nextOpen ? ' [you decide what follows]' : '';
    const question = step.question === null ? '' : ' [asks a question]';
    return `${step.key} ${MARKS[step.state]} ${step.title}${question}${next}`;
  });
  const head = `Walkthrough “${walkthrough.title}” is ${walkthrough.state}${walkthrough.waiting ? ', waiting for you to show a step' : ''}.`;
  return [head, ...lines].join('\n');
};
