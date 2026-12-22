import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import type {
  ReactionState,
  ReactionTargetKind,
  ReactionView,
} from '../../../../shared/validation/Reaction';
import { publishRowUpdated } from '../../library';

export interface ReactionRow {
  id: string;
  sessionId: string;
  userId: string | number;
  targetKind: ReactionTargetKind;
  targetId: string;
  emoji: string;
  quote: string;
  state: ReactionState;
  failure: string | null;
  messageId: string | null;
  removalMessageId: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
  removedAt: Date | null;
}

export const REACTION_COLUMNS = `"id", "sessionId", "userId", "targetKind", "targetId", "emoji",
  "quote", "state", "failure", "messageId", "removalMessageId", "createdAt", "deliveredAt",
  "removedAt"`;

export const reactionRows = async (
  sql: string,
  bind: Array<unknown>,
): Promise<Array<ReactionRow>> =>
  sequelize.query<ReactionRow>(sql, { bind, type: QueryTypes.SELECT });

export const reactionViewOf = (row: ReactionRow): ReactionView => ({
  id: row.id,
  sessionId: row.sessionId,
  targetKind: row.targetKind,
  targetId: row.targetId,
  emoji: row.emoji,
  quote: row.quote,
  state: row.state,
  failure: row.failure,
  messageId: row.messageId,
  removalMessageId: row.removalMessageId,
  createdAt: row.createdAt.toISOString(),
  deliveredAt: row.deliveredAt?.toISOString() ?? null,
  removedAt: row.removedAt?.toISOString() ?? null,
});

export const publishReaction = (row: ReactionRow): void => {
  publishRowUpdated(Number(row.userId), {
    type: 'rowUpdated',
    kind: 'reaction',
    row: reactionViewOf(row),
  });
};

export const publishAll = (rows: ReadonlyArray<ReactionRow>): void => {
  for (const row of rows) publishReaction(row);
};

export const readReaction = async (userId: number, id: string): Promise<ReactionRow | null> => {
  const [row] = await reactionRows(
    `SELECT ${REACTION_COLUMNS} FROM "sessionReactions" WHERE "id" = $1 AND "userId" = $2`,
    [id, userId],
  );
  return row ?? null;
};

export const listReactions = async (
  userId: number,
  sessionId: string,
): Promise<Array<ReactionRow>> =>
  reactionRows(
    `SELECT ${REACTION_COLUMNS} FROM "sessionReactions"
      WHERE "sessionId" = $1 AND "userId" = $2 ORDER BY "createdAt", "id"`,
    [sessionId, userId],
  );

export const activeReaction = async (
  sessionId: string,
  targetKind: ReactionTargetKind,
  targetId: string,
  emoji: string,
): Promise<ReactionRow | null> => {
  const [row] = await reactionRows(
    `SELECT ${REACTION_COLUMNS} FROM "sessionReactions"
      WHERE "sessionId" = $1 AND "targetKind" = $2 AND "targetId" = $3 AND "emoji" = $4
        AND "removedAt" IS NULL`,
    [sessionId, targetKind, targetId, emoji],
  );
  return row ?? null;
};

interface NewReaction {
  userId: number;
  sessionId: string;
  targetKind: ReactionTargetKind;
  targetId: string;
  emoji: string;
  quote: string;
}

export const insertReaction = async (reaction: NewReaction): Promise<ReactionRow> => {
  const [row] = await reactionRows(
    `INSERT INTO "sessionReactions"
       ("id", "sessionId", "userId", "targetKind", "targetId", "emoji", "quote")
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)
     RETURNING ${REACTION_COLUMNS}`,
    [
      reaction.sessionId,
      reaction.userId,
      reaction.targetKind,
      reaction.targetId,
      reaction.emoji,
      reaction.quote,
    ],
  );
  if (row === undefined) throw new Error('The reaction insert returned no row');
  return row;
};
