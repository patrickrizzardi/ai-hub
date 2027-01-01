import * as v from 'valibot';
import { parkedLabel } from '../../../shared/planning/ledger';
import { DriversAnswerSchema } from '../../../shared/planning/strategic';
import { questionOf } from '../../../shared/planning/sequences';
import type { PlanSessionView, PlanShown, PlanStep } from '../../../shared/validation/PlanSession';
import type { PlanCaller } from './finish';
import { parentLineOf, shownLessons, strategicParents } from './parent';
import { docCandidatesFor, docsVerifiers, lensesFor, overlapFlags, parkedFor } from './reads';
import type { PlanContext } from './reads';

/*
 * What the hub shows with a session's current question (shared/planning/sequences.ts `shows`),
 * worked out after the session's write: the similar open plans (O1), the parked entries (O2), the
 * verifier lenses (O12), the docs (O13), the lessons (S3) and the parent line an experiment plans
 * (E1).
 */

export const contextOf = (caller: PlanCaller, view: PlanSessionView): PlanContext => ({
  ...caller,
  answered: Object.fromEntries(
    view.answers
      .filter((row) => row.status === 'answered')
      .map((row) => [row.questionKey, row.answer]),
  ),
  states: Object.fromEntries(
    view.answers.map((row) => [row.questionKey, { status: row.status, answer: row.answer }]),
  ),
  planId: view.planId,
  parentPlanId: view.parentPlanId,
  lineKey: view.lineKey,
});

// The parent line E1 shows: the line as S7 wrote it, and S4's unknown and constraint.
const parentLineShown = async (userId: number, view: PlanSessionView): Promise<PlanShown> => {
  if (view.parentPlanId === null) {
    return { kind: 'unavailable', why: 'This session plans no line: its parent plan is gone' };
  }
  const found = await parentLineOf(userId, view.parentPlanId, view.lineKey ?? '');
  if ('missing' in found) return { kind: 'unavailable', why: found.missing };
  const drivers = v.safeParse(DriversAnswerSchema, found.record.answers['S4']);
  const constraint = drivers.success ? drivers.output.constraint : undefined;
  return {
    kind: 'parentLine',
    planId: found.plan.id,
    title: found.plan.title,
    line: {
      key: found.line.key,
      goal: found.line.goal,
      entry: found.line.entry,
      exit: found.line.exit,
    },
    unknown: drivers.success ? (drivers.output.unknown ?? null) : null,
    constraint: constraint === undefined ? null : `${constraint.area}: ${constraint.why}`,
  };
};

// What the hub shows with the current question, worked out after the write (reads.ts).
const shownFor = async (caller: PlanCaller, view: PlanSessionView): Promise<PlanShown | null> => {
  const shows = view.current === null ? undefined : questionOf(view.current.key)?.shows;
  if (shows === undefined) return null;
  const ctx = contextOf(caller, view);
  if (shows === 'lenses') return { kind: 'lenses', lenses: await lensesFor(ctx) };
  if (shows === 'lessons') return { kind: 'lessons', lessons: await shownLessons(caller.userId) };
  if (shows === 'parentLine') return parentLineShown(caller.userId, view);
  if (shows === 'strategicParents') {
    return {
      kind: 'strategicParents',
      plans: await strategicParents(caller.userId, view.parentPlanId),
    };
  }
  if (shows === 'docs') {
    const [found, verifiers] = await Promise.all([docCandidatesFor(ctx), docsVerifiers(ctx)]);
    return { kind: 'docs', ...found, docsVerifiers: verifiers };
  }
  if (shows === 'overlap') {
    const flags = await overlapFlags(ctx);
    return {
      kind: 'overlap',
      flags: flags.map((flag) => ({ planId: flag.id, title: flag.title, shared: flag.shared })),
    };
  }
  const parked = await parkedFor(ctx);
  return 'unavailable' in parked
    ? { kind: 'unavailable', why: parked.unavailable }
    : { kind: 'parked', entries: parked.entries.map(parkedLabel) };
};

export const withShown = async (caller: PlanCaller, step: PlanStep): Promise<PlanStep> => {
  const { current } = step.session;
  if (current === null) return step;
  const shown = await shownFor(caller, step.session);
  return { ...step, session: { ...step.session, current: { ...current, shown } } };
};
