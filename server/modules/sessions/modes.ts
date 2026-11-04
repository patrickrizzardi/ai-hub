import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import { publishSessionUpdated } from './sessions';

/*
 * A session's mode as its tool calls are held to it (shared/validation/Session.ts SessionMode,
 * claude/modeHook.ts). The stored row is the truth; a turn is built with the mode its row held when
 * the turn started, and the hook asks currentMode on every tool call, so a change made while the
 * turn runs (an accept that waits on the leader, the leader's approval) holds the run from its next
 * call rather than from its next turn.
 *
 * storeMode is the one writer of a session's mode after its row is created: it updates the row and,
 * once the write has committed, records the mode here and pushes the session's view. A change that
 * rolls back is never recorded. Since every change comes through here, a recorded mode is never
 * older than the row, and currentMode prefers it to the mode the turn started with.
 *
 * The record holds one entry per session whose mode changed since the hub started (a uuid and a
 * word each); it is never pruned, because an entry dropped while a turn of its session runs would
 * hand that turn back the mode it started with. A restart empties it, and every turn after that
 * starts from the row.
 */

const recorded = new Map<string, SessionMode>();

// The mode the session's tool calls are held to now: the latest change, else the mode its turn
// started with.
export const currentMode = (sessionId: string, started: SessionMode): SessionMode =>
  recorded.get(sessionId) ?? started;

/*
 * Sets the session's mode, inside `transaction` when given (recorded once it commits), else at
 * once. Leaves updatedAt alone: a change of mode is not the session's own activity. Answers whether
 * the row changed: false when it already had the mode or is not the user's.
 */
export const storeMode = async (
  target: { userId: number; sessionId: string },
  mode: SessionMode,
  transaction?: Transaction,
): Promise<boolean> => {
  const { userId, sessionId } = target;
  const [count] = await Session.update(
    { mode },
    {
      where: { id: sessionId, userId, mode: { [Op.ne]: mode } },
      silent: true,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
  if (count === 0) return false;
  const record = (): void => {
    recorded.set(sessionId, mode);
    publishSessionUpdated(userId, sessionId);
  };
  if (transaction === undefined) record();
  else transaction.afterCommit(record);
  return true;
};
