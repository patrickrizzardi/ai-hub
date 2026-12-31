import { plural } from '@/lib/words';
import type { BoardPlanView, BoardView, TaskView } from '@shared/validation/Board';
import type { SshUntil } from '@shared/validation/SshAccess';

import { parseGrantHours } from './grantClock';
import { waitsOn, waitsTarget } from './until';

/** How the next grant ends, as the picker holds it: hours as typed, no limit, or a card or plan picked. */
export interface TimerChoice {
  readonly mode: 'hours' | 'noLimit' | 'task' | 'plan';
  readonly hoursText: string;
  /** The card picked for `task`; null until one is. */
  readonly taskId: number | null;
  /** The plan picked for `plan`; null until one is. */
  readonly planId: number | null;
}

/** An hour is the default: the ssh tool runs commands, so a grant ends unless the user says otherwise. */
export const defaultChoice: TimerChoice = {
  mode: 'hours',
  hoursText: '1',
  taskId: null,
  planId: null,
};

/** The picker's choice that shows an `until`: the inverse of `untilOf`, so an edit opens on what is set. O(1). */
export const choiceOf = (until: SshUntil): TimerChoice => {
  if (until.kind === 'hours') {
    return { ...defaultChoice, mode: 'hours', hoursText: String(until.hours) };
  }
  if (until.kind === 'task') {
    return { ...defaultChoice, mode: 'task', taskId: until.taskId };
  }
  return until.kind === 'plan'
    ? { ...defaultChoice, mode: 'plan', planId: until.planId }
    : { ...defaultChoice, mode: 'noLimit' };
};

/** The `until` a choice sends, or null while it is not complete (bad hours, no card or plan picked). */
export const untilOf = (choice: TimerChoice): SshUntil | null => {
  if (choice.mode === 'noLimit') {
    return { kind: 'none' };
  }
  if (choice.mode === 'task') {
    return choice.taskId === null ? null : { kind: 'task', taskId: choice.taskId };
  }
  if (choice.mode === 'plan') {
    return choice.planId === null ? null : { kind: 'plan', planId: choice.planId };
  }
  const hours = parseGrantHours(choice.hoursText);
  return hours === null ? null : { kind: 'hours', hours };
};

/** The picker trigger's words for a live grant's `until`: "For 4 hours", "No limit", "Until card #12 done". */
export const untilTrigger = (until: SshUntil): string => {
  if (until.kind === 'hours') {
    return `For ${plural(until.hours, 'hour')}`;
  }
  return waitsOn(until) ? `Until ${waitsTarget(until)} done` : 'No limit';
};

/** The trigger's words for the next grant: what is picked so far, with a gap for what is not. */
export const choiceTrigger = (choice: TimerChoice): string => {
  const until = untilOf(choice);
  if (until !== null) {
    return untilTrigger(until);
  }
  if (choice.mode === 'task') {
    return 'Until a card is done';
  }
  return choice.mode === 'plan' ? 'Until a plan is done' : 'For … hours';
};

const closedStatuses: ReadonlySet<string> = new Set(['done', 'cancelled']);

/** The user's open cards (not done or cancelled), newest card first. O(n log n) time, O(n) memory. */
export const openCards = (board: BoardView): Array<TaskView> =>
  board.tasks.filter((task) => !closedStatuses.has(task.status)).sort((a, b) => b.id - a.id);

/** The user's open plans (not done or cancelled), newest plan first. O(n log n) time, O(n) memory. */
export const openPlans = (board: BoardView): Array<BoardPlanView> =>
  board.plans.filter((plan) => !closedStatuses.has(plan.status)).sort((a, b) => b.id - a.id);

/** How many of a plan's cards are done, and how many it has. O(n) time, O(1) memory. */
export const planProgress = (board: BoardView, planId: number): { done: number; total: number } => {
  const cards = board.tasks.filter((task) => task.planId === planId);
  return { done: cards.filter((task) => task.status === 'done').length, total: cards.length };
};
