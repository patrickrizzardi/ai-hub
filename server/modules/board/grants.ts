import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import BoardGrant from '../../database/models/BoardGrant';
import type { BoardGrantView } from '../../../shared/validation/Board';
import { BoardError } from './errors';

/*
 * boardGrants: which agent may move cards out of which status even when the card is not its own.
 * The owner edits the whole list at once; the move rules of slice 2 read it.
 */

export const findGrants = async (userId: number): Promise<Array<BoardGrantView>> =>
  (
    await BoardGrant.findAll({
      where: { userId },
      order: [
        ['agentId', 'ASC'],
        ['status', 'ASC'],
      ],
    })
  ).map(({ agentId, status }) => ({ agentId, status }));

// Replaces the user's grants with `grants`. An agent that is not the user's answers 400.
export const replaceGrants = async (
  userId: number,
  grants: ReadonlyArray<BoardGrantView>,
): Promise<Array<BoardGrantView>> => {
  await sequelize.transaction(async (transaction) => {
    const agentIds = [...new Set(grants.map((grant) => grant.agentId))];
    const ownedAgents = await Agent.findAll({
      attributes: ['id'],
      where: { userId },
      order: [['id', 'ASC']],
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    const ownedIds = new Set(ownedAgents.map(({ id }) => id));
    if (!agentIds.every((agentId) => ownedIds.has(agentId))) {
      throw new BoardError('A grant names an agent that does not exist', 'invalid');
    }
    await BoardGrant.destroy({ where: { userId }, transaction });
    await BoardGrant.bulkCreate(
      grants.map((grant) => ({ ...grant, userId })),
      { transaction },
    );
  });
  return findGrants(userId);
};
