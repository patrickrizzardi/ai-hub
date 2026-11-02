import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardGrant from '../../database/models/BoardGrant';
import Task from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import TaskEvent from '../../database/models/TaskEvent';
import type { TaskStatus } from '../../../shared/validation/Board';
import { delegateReach } from '../org/reach';
import { BoardError } from './errors';

/*
 * Which cards an agent sees (.claude/plans/board-contract.md, "Visibility"). An agent whose
 * boardScope is `all` sees every card of its user. With `reach` it sees:
 *  - the cards assigned to it, and the cards those depend on (direct dependencies);
 *  - the cards assigned to the agents its seat delegates to (org/reach.ts delegateReach);
 *  - the cards in a status it holds a boardGrants row on;
 *  - the cards it created itself (the contract is silent: without this a card an agent creates,
 *    which starts unassigned in backlog, would vanish from its own view the moment it exists).
 * A card outside that answers "Card not found", the same as a card that does not exist or belongs to
 * someone else, so an agent cannot probe the board for what it may not see.
 *
 * Read on every call, so a line drawn, a grant removed or a scope changed applies to the next call
 * of a session already running. One pass over the user's cards (three narrow columns) serves a list
 * and a single card alike.
 */

export interface Sighted {
  // the agents its seat delegates to: a card assigned to one has this agent as its lead
  reports: ReadonlySet<number>;
  // the statuses it holds a grant on
  granted: ReadonlySet<TaskStatus>;
  // the cards it sees; with boardScope all, every card
  ids: ReadonlySet<number>;
}

export const sightOf = async (userId: number, agentId: number): Promise<Sighted> => {
  const [agent, reach, grants, cards] = await Promise.all([
    Agent.findOne({ attributes: ['boardScope'], where: { id: agentId, userId } }),
    delegateReach(userId, agentId),
    BoardGrant.findAll({ where: { userId, agentId } }),
    Task.findAll({ attributes: ['id', 'status', 'assignedAgentId'], where: { userId } }),
  ]);
  const reports = new Set(reach.targets.map((target) => target.agentId));
  const granted = new Set(grants.map((grant) => grant.status));
  if (agent?.boardScope === 'all') {
    return { reports, granted, ids: new Set(cards.map((card) => card.id)) };
  }
  const own = cards.filter((card) => card.assignedAgentId === agentId).map((card) => card.id);
  const [dependencies, created] = await Promise.all([
    own.length === 0 ? [] : TaskDependency.findAll({ where: { userId, taskId: { [Op.in]: own } } }),
    TaskEvent.findAll({
      attributes: ['taskId'],
      where: { userId, actorAgentId: agentId, fromStatus: { [Op.is]: null } },
    }),
  ]);
  const ids = new Set<number>([
    ...own,
    ...dependencies.map((dependency) => dependency.dependsOnId),
    ...created.map((event) => event.taskId),
    ...cards
      .filter(
        (card) =>
          (card.assignedAgentId !== null && reports.has(card.assignedAgentId)) ||
          granted.has(card.status),
      )
      .map((card) => card.id),
  ]);
  return { reports, granted, ids };
};

// What the agent sees, or the not-found a missing card throws when `taskId` is not in it.
export const assertSees = async (
  userId: number,
  agentId: number,
  taskId: number,
): Promise<Sighted> => {
  const sight = await sightOf(userId, agentId);
  if (!sight.ids.has(taskId)) throw new BoardError('Card not found', 'notFound');
  return sight;
};
