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
    notes:
      live === undefined
        ? []
        : [
            `You are leading the owner through the walkthrough “${live.title}” (stepper tool). It moved to you with the session: call stepper with action read for its steps.`,
          ],
  };
};
