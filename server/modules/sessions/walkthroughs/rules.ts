import type {
  PressBody,
  PressKind,
  Step,
  StepAnswer,
  StepChange,
  StepQuestion,
  WalkthroughState,
} from '../../../../shared/validation/Walkthrough';
import { WALKTHROUGH_STEPS_MAX } from '../../../../shared/validation/Walkthrough';

export interface StepInput {
  title: string;
  body: string;
  nextOpen?: boolean | undefined;
  question?: StepQuestion | null | undefined;
}

export interface StepChanges {
  title?: string | undefined;
  body?: string | undefined;
  nextOpen?: boolean | undefined;
  question?: StepQuestion | null | undefined;
}

export interface Walkthrough {
  title: string;
  state: WalkthroughState;
  endReason: string | null;
  waiting: boolean;
  steps: Array<Step>;
  endedAt: string | null;
}

export interface Rejected {
  ok: false;
  reason: string;
}
export type Changed<Extra extends object = object> = { ok: true; walkthrough: Walkthrough } & Extra;
export type Outcome<Extra extends object = object> = Changed<Extra> | Rejected;

export interface PressResult {
  kind: PressKind;
  stepKey: string;
  nextKey: string | null;
  waiting: boolean;
  finished: boolean;
  answer: StepAnswer | null;
}

const reject = (reason: string): Rejected => ({ ok: false, reason });

const isOpenStep = (step: Step): boolean => step.state !== 'removed';

const isUnresolved = (step: Step): boolean =>
  step.state === 'ahead' || step.state === 'current' || step.state === 'stuck';

export const currentStep = (walkthrough: Walkthrough): Step | undefined =>
  walkthrough.steps.find((step) => step.state === 'current' || step.state === 'stuck');

const stepNumberOf = (key: string): number => Number.parseInt(key, 10);

export const standingSteps = (walkthrough: Walkthrough): Array<Step> =>
  walkthrough.steps.filter(isOpenStep);

const findStep = (walkthrough: Walkthrough, key: string): Step | undefined =>
  walkthrough.steps.find((step) => step.key === key);

const withStep = (walkthrough: Walkthrough, key: string, change: Partial<Step>): Walkthrough => ({
  ...walkthrough,
  steps: walkthrough.steps.map((step) => (step.key === key ? { ...step, ...change } : step)),
});

const freshStep = (key: string, input: StepInput): Step => ({
  key,
  title: input.title,
  body: input.body,
  nextOpen: input.nextOpen ?? false,
  question: input.question ?? null,
  state: 'ahead',
  postedAt: null,
  resolvedAt: null,
  stuckAt: null,
  stuckText: null,
  answer: null,
  added: null,
  edited: null,
  removed: null,
});

const questionProblem = (question: StepQuestion, keys: ReadonlyArray<string>): string | null => {
  const labels = question.options.map((option) => option.label.trim().toLowerCase());
  if (new Set(labels).size !== labels.length) return 'A step question needs distinct options';
  if (labels.includes('other')) {
    return "An option named Other is refused: the hub adds Other with a box for the owner's own words";
  }
  const unknown = question.options.find(
    (option) => option.goTo !== null && !keys.includes(option.goTo),
  );
  return unknown === undefined
    ? null
    : `The option “${unknown.label}” leads to step ${unknown.goTo ?? ''}, which does not exist`;
};

const questionsProblem = (steps: ReadonlyArray<Step>): string | null => {
  const keys = steps.filter(isOpenStep).map((step) => step.key);
  for (const step of steps) {
    if (step.question === null || step.state === 'removed') continue;
    const problem = questionProblem(step.question, keys);
    if (problem !== null) return `Step ${step.key}: ${problem}`;
    const leadsToItself = step.question.options.some((option) => option.goTo === step.key);
    if (leadsToItself) return `Step ${step.key}: an option cannot lead to its own step`;
  }
  return null;
};

export const startWalkthrough = (
  title: string,
  inputs: ReadonlyArray<StepInput>,
  now: string,
): Outcome => {
  if (inputs.length === 0) return reject('A walkthrough needs at least one step');
  if (inputs.length > WALKTHROUGH_STEPS_MAX) {
    return reject(`A walkthrough has at most ${WALKTHROUGH_STEPS_MAX} steps`);
  }
  const steps = inputs.map((input, index) => freshStep(String(index + 1), input));
  const problem = questionsProblem(steps);
  if (problem !== null) return reject(problem);
  const [first, ...rest] = steps;
  if (first === undefined) return reject('A walkthrough needs at least one step');
  return {
    ok: true,
    walkthrough: {
      title,
      state: 'live',
      endReason: null,
      waiting: false,
      endedAt: null,
      steps: [{ ...first, state: 'current', postedAt: now }, ...rest],
    },
  };
};

const refuseUnlessLive = (walkthrough: Walkthrough): Rejected | null =>
  walkthrough.state === 'live'
    ? null
    : reject(`This walkthrough is ${walkthrough.state}; start a new one`);

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const nextKeyAfter = (walkthrough: Walkthrough, afterKey: string | null): string | Rejected => {
  const numbers = walkthrough.steps.map((step) => stepNumberOf(step.key));
  if (afterKey === null) return String(Math.max(0, ...numbers) + 1);
  const base = stepNumberOf(afterKey);
  const taken = new Set(walkthrough.steps.map((step) => step.key));
  for (const letter of LETTERS) {
    if (!taken.has(`${base}${letter}`)) return `${base}${letter}`;
  }
  return reject(`Step ${base} already has 26 added steps`);
};

export interface StepAddition {
  input: StepInput;
  afterKey: string | null;
  reason: string;
}

export const addStep = (
  walkthrough: Walkthrough,
  { input, afterKey, reason }: StepAddition,
  now: string,
): Outcome<{ key: string }> => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  if (standingSteps(walkthrough).length >= WALKTHROUGH_STEPS_MAX) {
    return reject(`A walkthrough has at most ${WALKTHROUGH_STEPS_MAX} steps`);
  }
  if (afterKey !== null && findStep(walkthrough, afterKey) === undefined) {
    return reject(`There is no step ${afterKey} to add after`);
  }
  const key = nextKeyAfter(walkthrough, afterKey);
  if (typeof key !== 'string') return key;
  const position =
    afterKey === null
      ? walkthrough.steps.length
      : walkthrough.steps.findIndex((step) => step.key === afterKey) + 1;
  const added: Step = { ...freshStep(key, input), added: { reason, at: now } };
  const steps = [
    ...walkthrough.steps.slice(0, position),
    added,
    ...walkthrough.steps.slice(position),
  ];
  const problem = questionsProblem(steps);
  if (problem !== null) return reject(problem);
  const current = steps.findIndex((step) => step.state === 'current' || step.state === 'stuck');
  const beforeCurrent = current !== -1 && position <= current;
  if (!beforeCurrent) return { ok: true, key, walkthrough: { ...walkthrough, steps } };
  return {
    ok: true,
    key,
    walkthrough: {
      ...walkthrough,
      steps: steps.map((step) => {
        if (step.key === key) return { ...step, state: 'current', postedAt: now };
        if (step.state === 'current' || step.state === 'stuck') {
          return { ...step, state: 'ahead', stuckAt: null, stuckText: null };
        }
        return step;
      }),
    },
  };
};

const questionText = (question: StepQuestion | null): string =>
  question === null
    ? ''
    : `${question.text} [${question.options.map((option) => option.label).join(' | ')}]`;

const changesOf = (step: Step, changes: StepChanges): Array<StepChange> => {
  const found: Array<StepChange> = [];
  if (changes.title !== undefined && changes.title !== step.title) {
    found.push({ field: 'title', from: step.title, to: changes.title });
  }
  if (changes.body !== undefined && changes.body !== step.body) {
    found.push({ field: 'body', from: step.body, to: changes.body });
  }
  if (changes.question !== undefined) {
    const from = questionText(step.question);
    const to = questionText(changes.question);
    if (from !== to) found.push({ field: 'question', from, to });
  }
  if (changes.nextOpen !== undefined && changes.nextOpen !== step.nextOpen) {
    found.push({ field: 'nextOpen', from: String(step.nextOpen), to: String(changes.nextOpen) });
  }
  return found;
};

export interface StepEdit {
  key: string;
  changes: StepChanges;
  reason: string;
}

export const editStep = (
  walkthrough: Walkthrough,
  { key, changes, reason }: StepEdit,
  now: string,
): Outcome => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const step = findStep(walkthrough, key);
  if (step === undefined) return reject(`There is no step ${key}`);
  if (!isUnresolved(step)) {
    return reject(`Step ${key} is ${step.state}; add a step instead of editing it`);
  }
  const found = changesOf(step, changes);
  if (found.length === 0) return reject(`Nothing about step ${key} changes`);
  const edited = {
    reason,
    at: now,
    changes: [...(step.edited?.changes ?? []), ...found],
  };
  const patch: Partial<Step> = {
    ...(changes.title === undefined ? {} : { title: changes.title }),
    ...(changes.body === undefined ? {} : { body: changes.body }),
    ...(changes.nextOpen === undefined ? {} : { nextOpen: changes.nextOpen }),
    ...(changes.question === undefined ? {} : { question: changes.question }),
    edited,
    ...(step.state === 'stuck'
      ? { state: 'current' as const, stuckAt: null, stuckText: null }
      : {}),
  };
  const next = withStep(walkthrough, key, patch);
  const problem = questionsProblem(next.steps);
  return problem === null ? { ok: true, walkthrough: next } : reject(problem);
};

export interface StepRemoval {
  key: string;
  reason: string;
}

export const removeStep = (
  walkthrough: Walkthrough,
  { key, reason }: StepRemoval,
  now: string,
): Outcome => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const step = findStep(walkthrough, key);
  if (step === undefined) return reject(`There is no step ${key}`);
  if (step.state === 'current' || step.state === 'stuck') {
    return reject(`Step ${key} is the one the owner is on; show another step first`);
  }
  if (step.state !== 'ahead') return reject(`Step ${key} is already ${step.state}`);
  const leadsHere = walkthrough.steps.find(
    (other) =>
      other.state !== 'removed' &&
      other.question?.options.some((option) => option.goTo === key) === true,
  );
  if (leadsHere !== undefined) {
    return reject(
      `An option on step ${leadsHere.key} leads to step ${key}; edit that question first`,
    );
  }
  return {
    ok: true,
    walkthrough: withStep(walkthrough, key, { state: 'removed', removed: { reason, at: now } }),
  };
};

export const showStep = (walkthrough: Walkthrough, key: string, now: string): Outcome => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const step = findStep(walkthrough, key);
  if (step === undefined) return reject(`There is no step ${key}`);
  if (step.state === 'current' || step.state === 'stuck') {
    return reject(`Step ${key} is showing already`);
  }
  if (step.state !== 'ahead') return reject(`Step ${key} is ${step.state} and cannot be shown`);
  return {
    ok: true,
    walkthrough: {
      ...walkthrough,
      waiting: false,
      steps: walkthrough.steps.map((candidate) => {
        if (candidate.key === key) return { ...candidate, state: 'current', postedAt: now };
        if (candidate.state === 'current' || candidate.state === 'stuck') {
          return { ...candidate, state: 'ahead', stuckAt: null, stuckText: null };
        }
        return candidate;
      }),
    },
  };
};

export const endWalkthrough = (
  walkthrough: Walkthrough,
  reason: string | null,
  now: string,
): Outcome<{ finished: boolean }> => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const complete = !walkthrough.steps.some(isUnresolved);
  if (!complete && reason === null) {
    return reject('Steps are still open: say why the walkthrough ends early');
  }
  return {
    ok: true,
    finished: complete,
    walkthrough: {
      ...walkthrough,
      state: complete ? 'finished' : 'ended',
      endReason: reason,
      waiting: false,
      endedAt: now,
    },
  };
};

export interface StuckMark {
  key: string;
  text: string;
}

export const markStuck = (
  walkthrough: Walkthrough,
  { key, text }: StuckMark,
  now: string,
): Outcome => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const step = findStep(walkthrough, key);
  if (step === undefined || (step.state !== 'current' && step.state !== 'stuck')) {
    return reject(`Step ${key} is not the step the owner is on`);
  }
  return {
    ok: true,
    walkthrough: withStep(walkthrough, key, { state: 'stuck', stuckAt: now, stuckText: text }),
  };
};

const answerProblem = (step: Step, answer: StepAnswer | undefined): string | null => {
  if (step.question === null) return `Step ${step.key} asks no question`;
  if (answer === undefined) return 'An answer needs picked or text';
  if (answer.picked === null) {
    return (answer.text ?? '').trim() === '' ? "Other needs the owner's own words" : null;
  }
  return step.question.options[answer.picked] === undefined
    ? `Option ${answer.picked} does not exist`
    : null;
};

interface Resolution {
  state: 'done' | 'skipped';
  answer: StepAnswer | null;
}

const resolveStep = (
  walkthrough: Walkthrough,
  step: Step,
  resolution: Resolution,
  now: string,
): Walkthrough =>
  withStep(walkthrough, step.key, {
    state: resolution.state,
    resolvedAt: now,
    answer: resolution.answer,
    stuckAt: null,
    stuckText: null,
  });

interface Advance {
  goTo: string | null;
  forceWait: boolean;
}

const advanceFrom = (
  walkthrough: Walkthrough,
  step: Step,
  { goTo, forceWait }: Advance,
  now: string,
): { walkthrough: Walkthrough; nextKey: string | null; waiting: boolean; finished: boolean } => {
  if (step.nextOpen || forceWait) {
    return {
      walkthrough: { ...walkthrough, waiting: true },
      nextKey: null,
      waiting: true,
      finished: false,
    };
  }
  const here = walkthrough.steps.findIndex((candidate) => candidate.key === step.key);
  const jump = goTo === null ? undefined : findStep(walkthrough, goTo);
  const target =
    jump !== undefined && jump.state === 'ahead'
      ? jump
      : walkthrough.steps.slice(here + 1).find((candidate) => candidate.state === 'ahead');
  if (target === undefined) {
    return {
      walkthrough: { ...walkthrough, state: 'finished', waiting: false, endedAt: now },
      nextKey: null,
      waiting: false,
      finished: true,
    };
  }
  const targetAt = walkthrough.steps.findIndex((candidate) => candidate.key === target.key);
  const steps = walkthrough.steps.map((candidate, index) => {
    if (candidate.key === target.key) {
      return { ...candidate, state: 'current' as const, postedAt: now };
    }
    const jumpedOver = index > here && index < targetAt && candidate.state === 'ahead';
    return jumpedOver ? { ...candidate, state: 'skipped' as const, resolvedAt: now } : candidate;
  });
  return {
    walkthrough: { ...walkthrough, waiting: false, steps },
    nextKey: target.key,
    waiting: false,
    finished: false,
  };
};

const stepBack = (
  walkthrough: Walkthrough,
  step: Step,
  now: string,
): Outcome<{ nextKey: string }> => {
  const here = walkthrough.steps.findIndex((candidate) => candidate.key === step.key);
  const earlier = walkthrough.steps
    .slice(0, here)
    .reverse()
    .find((candidate) => candidate.state === 'done' || candidate.state === 'skipped');
  if (earlier === undefined) return reject('There is no earlier step to go back to');
  return {
    ok: true,
    nextKey: earlier.key,
    walkthrough: {
      ...walkthrough,
      waiting: false,
      steps: walkthrough.steps.map((candidate) => {
        if (candidate.key === earlier.key) {
          return { ...candidate, state: 'current', postedAt: now, resolvedAt: null, answer: null };
        }
        if (candidate.key === step.key) {
          return { ...candidate, state: 'ahead', stuckAt: null, stuckText: null };
        }
        return candidate;
      }),
    },
  };
};

export const pressStep = (
  walkthrough: Walkthrough,
  body: PressBody,
  now: string,
): Outcome<{ press: PressResult }> => {
  const refused = refuseUnlessLive(walkthrough);
  if (refused !== null) return refused;
  const step = currentStep(walkthrough);
  if (step === undefined || step.key !== body.stepKey) {
    return reject(`Step ${body.stepKey} is not the step the owner is on`);
  }
  const result = (extra: Partial<PressResult>): PressResult => ({
    kind: body.kind,
    stepKey: step.key,
    nextKey: null,
    waiting: false,
    finished: false,
    answer: null,
    ...extra,
  });
  if (body.kind === 'back') {
    const back = stepBack(walkthrough, step, now);
    if (!back.ok) return back;
    return {
      ok: true,
      walkthrough: back.walkthrough,
      press: result({ nextKey: back.nextKey }),
    };
  }
  if (body.kind === 'done' && step.question !== null) {
    return reject(`Step ${step.key} asks a question: answer it, or skip the step`);
  }
  if (body.kind === 'answer') {
    const problem = answerProblem(step, body.answer);
    if (problem !== null) return reject(problem);
  }
  const answer = body.kind === 'answer' && body.answer !== undefined ? body.answer : null;
  const goTo =
    answer !== null && answer.picked !== null
      ? (step.question?.options[answer.picked]?.goTo ?? null)
      : null;
  const resolved = resolveStep(
    walkthrough,
    step,
    { state: body.kind === 'skip' ? 'skipped' : 'done', answer },
    now,
  );
  const advanced = advanceFrom(
    resolved,
    step,
    { goTo, forceWait: answer !== null && answer.picked === null },
    now,
  );
  return {
    ok: true,
    walkthrough: advanced.walkthrough,
    press: result({
      nextKey: advanced.nextKey,
      waiting: advanced.waiting,
      finished: advanced.finished,
      answer,
    }),
  };
};
