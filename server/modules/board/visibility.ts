import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardGrant from '../../database/models/BoardGrant';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import TaskDependency from '../../database/models/TaskDependency';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';
import type { TaskStatus } from '../../../shared/validation/Board';
import { delegateReach } from '../org/reach';
import { BoardError } from './errors';

/*
 * Which cards an agent sees (.claude/plans/board-contract.md, "Visibility"). An agent whose
 * boardScope is `all`, or that the owner made a board admin (agents.boardAdmin, which assigns and
 * edits any card, permission.ts), sees every card of its user. With `reach` it sees:
 *  - the cards assigned to it, and the cards those depend on (direct dependencies);
 *  - the cards assigned to the agents its seat delegates to (org/reach.ts delegateReach);
 *  - the cards in a status it holds a boardGrants row on;
 *  - the cards it created itself (the contract is silent: without this a card an agent creates,
 *    which starts unassigned in backlog, would vanish from its own view the moment it exists).
 *  - for a call made by a session (`sessionId`), the one card the session was dispatched for
 *    (sessions.sentForTaskId, set only from dispatch_agent's taskId, which the dispatcher had to see
 *    itself). A worker is not the card's assignee, so without this it could not read the card it was
 *    sent for. It is that card only: not its dependencies, siblings or plan, and not for any other
 *    session of the same agent.
 *  - for a call made by a verifier session (a taskVerifications row naming the session and the
 *    agent, written when the hub launched it, board/verify.ts), the card it was launched to verify:
 *    without it the verifier could not read the claims and history it is checking. That card only,
 *    and only for that session; it grants no write (permission.ts decides those on its own).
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
  // the cards it sees; with boardScope all or boardAdmin, every card
  ids: ReadonlySet<number>;
}

// The cards the session was dispatched for or launched to verify. The session must be the agent's
// own, of this user; a verification row counts only when it names both.
const sessionCardsOf = async (
  userId: number,
  agentId: number,
  sessionId: string | undefined,
): Promise<Array<number>> => {
  if (sessionId === undefined) return [];
  const [session, verifications] = await Promise.all([
    Session.findOne({ attributes: ['sentForTaskId'], where: { id: sessionId, userId, agentId } }),
    TaskVerification.findAll({ attributes: ['taskId'], where: { userId, agentId, sessionId } }),
  ]);
  return [
    ...(session?.sentForTaskId === undefined || session.sentForTaskId === null
      ? []
      : [session.sentForTaskId]),
    ...verifications.map((row) => row.taskId),
  ];
};

export const sightOf = async (
  userId: number,
  agentId: number,
  sessionId?: string,
): Promise<Sighted> => {
  const [agent, reach, grants, cards, sessionCards] = await Promise.all([
    Agent.findOne({ attributes: ['boardScope', 'boardAdmin'], where: { id: agentId, userId } }),
    delegateReach(userId, agentId),
    BoardGrant.findAll({ where: { userId, agentId } }),
    Task.findAll({ attributes: ['id', 'status', 'assignedAgentId'], where: { userId } }),
    sessionCardsOf(userId, agentId, sessionId),
  ]);
  const reports = new Set(reach.targets.map((target) => target.agentId));
  const granted = new Set(grants.map((grant) => grant.status));
  if (agent?.boardScope === 'all' || agent?.boardAdmin === true) {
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
    ...sessionCards,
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

// What the agent (as the session, when given) sees, or the not-found a missing card throws when `taskId` is not in it.
export const assertSees = async (
  userId: number,
  agentId: number,
  taskId: number,
  sessionId?: string,
): Promise<Sighted> => {
  const sight = await sightOf(userId, agentId, sessionId);
  if (!sight.ids.has(taskId)) throw new BoardError('Card not found', 'notFound');
  return sight;
};
