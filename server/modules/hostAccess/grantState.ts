import type { ServerGrantStatus, ServerGrantUntil } from '../../../shared/validation/ServerGrant';
import type { TaskStatus } from '../../../shared/validation/Board';

/*
 * Whether a server grant lets the agent act at a moment, worked out from the row and the state of
 * the card or plan it is tied to, on every call. Nothing here is a timer or a stored flag: a grant
 * whose date passed, or whose card was just closed, is refused on the very next call, with the
 * reason naming when or why it ended. Pure, so the rules are tested without a database.
 */

// The grant row and the status of the card or plan it names (null when it names none, or the row is gone).
export interface GrantFacts {
  revokedAt: Date | null;
  until: ServerGrantUntil;
  expiresAt: Date | null;
  taskId: number | null;
  planId: number | null;
  // when and how its card or plan first moved into done or cancelled (migration 101's triggers)
  endedAt: Date | null;
  endedStatus: TaskStatus | null;
  taskStatus: TaskStatus | null;
  planStatus: TaskStatus | null;
}

export type GrantState =
  | { status: 'active'; reason: null }
  | { status: Exclude<ServerGrantStatus, 'active'>; reason: string };

// The statuses that end a grant tied to a card or a plan.
const ENDING_STATUSES: ReadonlyArray<TaskStatus> = ['done', 'cancelled'];

/*
 * O(1) time and memory. A grant tied to a card or plan whose row cannot be found is ended, not
 * active: refusing is the safe reading of a missing fact. A grant whose `until` and columns
 * disagree cannot be stored (migration 101), so an hours grant with no date is treated as expired.
 */
export const grantStateOf = (facts: GrantFacts, now: Date): GrantState => {
  if (facts.revokedAt !== null) {
    return {
      status: 'revoked',
      reason: `the grant was revoked at ${facts.revokedAt.toISOString()}`,
    };
  }
  if (facts.until === 'hours') {
    if (facts.expiresAt === null || facts.expiresAt.getTime() <= now.getTime()) {
      return {
        status: 'expired',
        reason: `the grant expired at ${facts.expiresAt?.toISOString() ?? 'an unknown time'}`,
      };
    }
    return { status: 'active', reason: null };
  }
  if (facts.until === 'card') return tiedState('card', facts.taskId, facts.taskStatus, facts);
  if (facts.until === 'plan') return tiedState('plan', facts.planId, facts.planStatus, facts);
  return { status: 'active', reason: null };
};

/*
 * An end is final: a card or plan moved back out of done or cancelled (by the owner, or by a lead
 * agent's board move) keeps its grant ended, so an agent cannot win access back by reopening it.
 */
const tiedState = (
  kind: 'card' | 'plan',
  id: number | null,
  status: TaskStatus | null,
  { endedAt, endedStatus }: Pick<GrantFacts, 'endedAt' | 'endedStatus'>,
): GrantState => {
  const label = `${kind} #${id ?? '?'}`;
  if (status === null) {
    return { status: 'ended', reason: `the grant ended: its ${label} no longer exists` };
  }
  if (ENDING_STATUSES.includes(status)) {
    return { status: 'ended', reason: `the grant ended: its ${label} is ${status}` };
  }
  if (endedAt !== null) {
    return {
      status: 'ended',
      reason: `the grant ended at ${endedAt.toISOString()}, when its ${label} was ${endedStatus ?? 'closed'}; reopening it does not bring the grant back`,
    };
  }
  return { status: 'active', reason: null };
};
