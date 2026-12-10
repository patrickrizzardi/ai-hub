import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { fileForOwner } from '../board/moves';
import { insertTask } from '../board/tasks';
import { inBoardTransaction } from '../board/write';
import { loadRedactor } from '../secrets/userRedactor';
import type { Write } from '../board/write';

export interface OwnerCardCaller {
  userId: number;
  sessionId: string;
  agentId: number;
}

export interface OwnerCard {
  title: string;
  notes: string;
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

export const fileOwnerCard = async (
  { userId, sessionId, agentId }: OwnerCardCaller,
  card: OwnerCard,
  { onlyIfNoneOpen }: { onlyIfNoneOpen: boolean },
): Promise<number | null> => {
  const redactor = await loadRedactor(userId);
  const scrubbedTitle = redactor.text(card.title);
  return inBoardTransaction(userId, async (write) => {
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
      scrubbedTitle.length > TITLE_MAX
        ? `${scrubbedTitle.slice(0, TITLE_MAX - 1)}…`
        : scrubbedTitle;
    const task = await insertTask(write, actor, {
      title,
      notes: redactor.text(card.notes),
      projectId: session?.projectId ?? null,
    });
    await fileForOwner(write, actor, task, card.reason);
    return task.id;
  });
};
