import type { Transaction } from 'sequelize';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import { storeMode } from '../sessions/modes';

/*
 * A worker session's mode as the backbrief holds it (backbrief.ts, shared/validation/Session.ts
 * SessionMode), worked out from state rather than written by each event, so no event can leave it
 * wrong for a wait another event opened:
 *
 *  - accept  while a card waits, blocked, on its leader's answer to a backbrief this session accepted
 *            it with (tasks.backbrief state 'waiting', sessionId this session), or while the session
 *            awaits its first accept (sessions.awaitsAccept, migration 68: it was dispatched for a
 *            card on a line whose back brief switch is on, and no accept of its has yet been approved
 *            or gone through without waiting);
 *  - work    otherwise.
 *
 * Only a work or accept session is moved: a consult or brief session runs no accept_task, so the
 * backbrief never governs it. Every backbrief event calls settleBriefMode after its write (an accept,
 * an answer of any kind, an approval that found no holder, a wait withdrawn by another move), and an
 * event that ends the session's first-accept hold clears awaitsAccept first (endAcceptHold). The mode
 * is stored through sessions/modes.ts storeMode, so a running turn is held to it from its next tool
 * call once the write commits.
 *
 * The session's row is locked before the cards are read, so two writes settling one session (two
 * accepts of its in parallel, an answer racing an accept) settle it one after the other, the second
 * reading the cards as the first committed them: the mode stored last always reflects every wait.
 */

interface At {
  userId: number;
  transaction: Transaction;
}

// The card of this user's on which the session's backbrief waits, or null. Locks nothing.
export const waitingCardOf = async (
  at: At,
  sessionId: string,
): Promise<{ id: number; title: string } | null> => {
  const [card] = await sequelize.query<{ id: number; title: string }>(
    `SELECT "id", "title" FROM "tasks"
      WHERE "userId" = :userId AND "status" = 'blocked'
        AND "backbrief"->>'state' = 'waiting' AND "backbrief"->>'sessionId' = :sessionId
      ORDER BY "id" LIMIT 1`,
    {
      replacements: { userId: at.userId, sessionId },
      type: QueryTypes.SELECT,
      transaction: at.transaction,
    },
  );
  return card === undefined ? null : { id: Number(card.id), title: card.title };
};

// Locks the session's row for the rest of the write; null when it is gone or not the user's.
export const lockSession = async (
  at: At,
  sessionId: string,
): Promise<{ mode: SessionMode; awaitsAccept: boolean } | null> =>
  Session.findOne({
    attributes: ['id', 'mode', 'awaitsAccept'],
    where: { id: sessionId, userId: at.userId },
    transaction: at.transaction,
    lock: at.transaction.LOCK.UPDATE,
  });

// An accept of the session's was approved or went through without waiting: its first-accept hold
// ends.
export const endAcceptHold = async (at: At, sessionId: string): Promise<void> => {
  await Session.update(
    { awaitsAccept: false },
    {
      where: { id: sessionId, userId: at.userId, awaitsAccept: true },
      silent: true,
      transaction: at.transaction,
    },
  );
};

// Stores the session's mode as the header derives it.
export const settleBriefMode = async (at: At, sessionId: string): Promise<void> => {
  const session = await lockSession(at, sessionId);
  if (session === null || (session.mode !== 'work' && session.mode !== 'accept')) return;
  const held = session.awaitsAccept || (await waitingCardOf(at, sessionId)) !== null;
  await storeMode({ userId: at.userId, sessionId }, held ? 'accept' : 'work', at.transaction);
};
