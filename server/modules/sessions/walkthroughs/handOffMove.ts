import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../database/models';

interface Moved {
  successorId: string;
  oldId: string;
  userId: number;
}

interface MovedWalkthroughs {
  ids: Array<string>;
  notes: Array<string>;
}

const movedNote = (title: string): string =>
  `You are leading the owner through the walkthrough “${title}” (stepper tool). It moved to you with the session: call stepper with action read for its steps.`;

export const liveWalkthroughNotes = async (
  userId: number,
  sessionId: string,
): Promise<Array<string>> => {
  const [live] = await sequelize.query<{ title: string }>(
    `SELECT "title" FROM "sessionWalkthroughs"
      WHERE "liveSessionId" = :sessionId AND "userId" = :userId AND "state" = 'live'
      ORDER BY "createdAt" DESC LIMIT 1`,
    { replacements: { sessionId, userId }, type: QueryTypes.SELECT },
  );
  return live === undefined ? [] : [movedNote(live.title)];
};

export const moveWalkthroughs = async (
  { successorId, oldId, userId }: Moved,
  transaction: Transaction,
): Promise<MovedWalkthroughs> => {
  const rows = await sequelize.query<{ id: string; title: string; state: string }>(
    `UPDATE "sessionWalkthroughs"
        SET "sessionIds" = array_append("sessionIds", :successorId::uuid),
            "liveSessionId" = :successorId::uuid
      WHERE "liveSessionId" = :oldId AND "userId" = :userId
     RETURNING "id", "title", "state"`,
    { replacements: { successorId, oldId, userId }, transaction, type: QueryTypes.SELECT },
  );
  const live = rows.find((row) => row.state === 'live');
  return {
    ids: rows.map((row) => row.id),
    notes: live === undefined ? [] : [movedNote(live.title)],
  };
};
