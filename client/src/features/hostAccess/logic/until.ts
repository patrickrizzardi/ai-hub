import { plural } from '@/lib/words';
import type { SshUntil } from '@shared/validation/SshAccess';

/** An `until` that waits on a board card or plan, not on the clock. */
export type WaitsUntil = Extract<SshUntil, { kind: 'task' | 'plan' }>;

export const waitsOn = (until: SshUntil): until is WaitsUntil =>
  until.kind === 'task' || until.kind === 'plan';

/** The card or plan an `until` waits on, as the hub numbers it: "card #12", "plan #7". */
export const waitsTarget = (until: WaitsUntil): string =>
  until.kind === 'task' ? `card #${until.taskId}` : `plan #${until.planId}`;

/**
 * How long a grant or a request lasts, as the words that follow "SSH admin access":
 * "for 4 hours", "with no limit", "until card #12 is done", "until plan #7 is done". O(1).
 */
export const untilWords = (until: SshUntil): string => {
  if (until.kind === 'hours') {
    return `for ${plural(until.hours, 'hour')}`;
  }
  return waitsOn(until) ? `until ${waitsTarget(until)} is done` : 'with no limit';
};
