import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { fileForOwner } from '../board/moves';
import { insertTask } from '../board/tasks';
import { inBoardTransaction } from '../board/write';
import type { Write } from '../board/write';

/*
 * A card the hub files for the owner on an agent session's behalf when a decision the agent needs
 * from the owner would otherwise be lost: a question the owner left unanswered
 * (ownerQuestions.ts) and an ask buried in a reply (decisionWatch.ts). It is the card planning
 * files (planning/owner.ts askOwner): created by the session's agent and moved by the hub straight
 * into blocked, blockedBy patrick, in the session's project, so it shows in the owner's Inbox and
 * the owner's answer on it wakes that session (board/moves.ts askerOf, boardWake.ts).
 *
 * `onlyIfNoneOpen` makes the card conditional: nothing is filed while the session already has a
 * card waiting on the owner, which is a card now blocked on the owner whose latest move into
 * blocked was made by this session (the agent's own move_task, a planning ask and an earlier card
 * of the hub's alike). The check and the insert run in one transaction under a per-session
 * advisory lock, so two filings racing for one session file exactly one.
 */

export interface OwnerCardCaller {
  userId: number;
  sessionId: string;
  agentId: number;
}

export interface OwnerCard {
  title: string;
  notes: string;
  // the card's blocked reason: what the owner answers and how
  reason: string;
}

const TITLE_MAX = 300;

const OPEN_CARD_SQL = `
SELECT 1 FROM "tasks" t
WHERE t."userId" = $1 AND t."status" = 'blocked' AND t."blockedBy" = 'patrick'
  AND (SELECT e."actorSessionId" FROM "taskEvents" e
       WHERE e."taskId" = t."id" AND e."toStatus" = 'blocked'
       ORDER BY e."id" DESC LIMIT 1) = $2
LIMIT 1`;

const hasOpenCard = async (write: Write, sessionId: string): Promise<boolean> => {
  const rows = await sequelize.query(OPEN_CARD_SQL, {
    bind: [write.userId, sessionId],
    type: QueryTypes.SELECT,
    transaction: write.transaction,
  });
  return rows.length > 0;
};

// Files the card and answers its id; null when `onlyIfNoneOpen` and the session has one open.
export const fileOwnerCard = async (
  { userId, sessionId, agentId }: OwnerCardCaller,
  card: OwnerCard,
  { onlyIfNoneOpen }: { onlyIfNoneOpen: boolean },
): Promise<number | null> =>
  inBoardTransaction(userId, async (write) => {
    if (onlyIfNoneOpen) {
      await sequelize.query('SELECT pg_advisory_xact_lock(hashtext($1))', {
        bind: [`ownerCard:${sessionId}`],
        type: QueryTypes.SELECT,
        transaction: write.transaction,
      });
      if (await hasOpenCard(write, sessionId)) return null;
    }
    const actor = { kind: 'agent', agentId, sessionId } as const;
    const session = await Session.findOne({
      attributes: ['projectId'],
      where: { id: sessionId, userId },
      transaction: write.transaction,
    });
    const title =
      card.title.length > TITLE_MAX ? `${card.title.slice(0, TITLE_MAX - 1)}…` : card.title;
    const task = await insertTask(write, actor, {
      title,
      notes: card.notes,
      projectId: session?.projectId ?? null,
    });
    await fileForOwner(write, actor, task, card.reason);
    return task.id;
  });
