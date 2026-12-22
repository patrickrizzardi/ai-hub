import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import TaskVerification from '../../database/models/TaskVerification';
import { HandoverBodySchema } from '../../../shared/validation/Session';
import type { HandoverReceivers, SessionView } from '../../../shared/validation/Session';
import type { AgentReport } from '../claude/tools/contract';
import { LibraryError } from '../library/errors';
import { publishFlow } from '../library/rowUpdated';
import { delegatorReach } from '../org/reach';
import { handoverMessage, wakeUpMessage } from './hubMessage';
import { sendHubMessage } from './dispatch';
import { reportToWaits } from './inbox';
import { questionsFor, withdrawQuestion } from './questions';
import { reportTo, setParentDispatcher } from './reports';
import { liveEndStored } from './handedOff';
import type { Dispatcher } from './reports';
import { runActivity } from './runState';
import {
  findSession,
  ownedSession,
  publishSessionAndAbove,
  publishSessionUpdated,
} from './sessions';
import { onTurnEnd } from './turns';

/*
 * Handing a session the owner started to one of their agents' sessions above it in the org chart,
 * and taking it back (shared/validation/Session.ts has the routes).
 *
 * A hand-over sets the session's parent to the receiving session and marks it handed over
 * (migration 44). Reach in the hub is a parent plus a delegate line (org/reach.ts
 * addressableTarget), so from then on the receiver's hub tools reach the session exactly as a
 * session it dispatched, and nothing else needs to know about hand-overs; the take-back clears
 * both, and the receiver's reach ends with the parent. The session's view carries handedTo, and the
 * owner's top-level list keeps it (sessions.ts).
 *
 * Who may receive is one rule, refusalOf, which gates the hand-over and lists the receivers alike.
 * The session must be the owner's own work session with no dispatcher, not handed over already. The
 * receiver must be another of the owner's work sessions, not one below the session (it would be its
 * own ancestor), whose agent's seat has a delegate line to the session's agent's seat. That line is
 * what grants the dispatcher tools, and a session is served its grants again with every message
 * (dispatch.ts), so the receiver holds them for the message that hands it the session however old
 * the session is. A session an agent dispatched has a parent and is refused, so a hand-over is one
 * level deep by construction.
 * A refusal is a 409 whose message says which rule failed; a session or receiver that is not the
 * owner's is the same 404 as one that does not exist. One user's hand-overs and take-backs run one
 * at a time, so two at once cannot both pass the checks and make a loop between them.
 *
 * The receiver is told by one hub message: the session, its agent and project, and the owner's
 * note, which is all it learns of the session's history. It is sent the way a wake-up is
 * (dispatch.ts sendHubMessage): into the receiver's running run, else starting one, a receiver
 * that has not run since the hub started included, held while it is paused, and like a wake-up it
 * takes no place under the width limit or the seat's cap. The session itself is told nothing, and a
 * run of it already going carries on.
 *
 * The session's reports go up to the receiver as a dispatched session's do (reports.ts): the
 * receiver is set as the session's dispatcher at the hand-over and again at the end of each of its
 * turns, since a report given once clears it and the owner's messages, unlike a dispatcher's, do
 * not set it. Which sessions are handed over, and to whom, is kept in process memory for that,
 * loaded from the stored flags at start (restoreHandovers).
 *
 * The take-back reports to the receiver once, as a stop would: a wait on the session ends with it,
 * or else the receiver gets it as a wake-up, and the owner's clients get one failure flow from the
 * session to the receiver. A report still owed to the receiver for the session is dropped, and a
 * question the session asked the receiver (ask_agent) is withdrawn, so its ask returns at once.
 *
 * Both writes push the session's row and the row of every session above it (sessions.ts
 * publishSessionAndAbove): the session's costs move from one line of sessions to another. The
 * stored rows are written with updatedAt left alone, since updatedAt is the session's last
 * activity.
 */

const conflict = (message: string): LibraryError => new LibraryError(message, 'conflict');

export const TAKEN_BACK_REPLY = 'taken back by its owner; it is no longer yours';

// The sessions handed over now, each with the session it is handed to.
const handed = new Map<string, string>();

const order = new Map<number, Promise<void>>();

const inHandoverOrder = async <T>(userId: number, work: () => Promise<T>): Promise<T> => {
  const result = (order.get(userId) ?? Promise.resolve()).then(work);
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (order.get(userId) === tail) order.delete(userId);
  });
  order.set(userId, tail);
  return result;
};

// A message to the user's receiving session; never throws, as a wake-up's never does.
const toReceiver = (
  userId: number,
  receiverId: string,
  text: string,
  fromSessionId: string | null,
): void => {
  sendHubMessage(userId, receiverId, text, fromSessionId).catch((error: unknown) => {
    console.error(`Sending a hub message to session ${receiverId} failed`, error);
  });
};

export const receiverDispatcher = (userId: number, receiverId: string): Dispatcher => ({
  to: receiverId,
  wake: async (report) => {
    try {
      await sendHubMessage(userId, receiverId, wakeUpMessage(report), report.sessionId);
    } catch (error) {
      console.error(`Sending a hub message to session ${receiverId} failed`, error);
      throw error;
    }
  },
});

// The receiver of the report of a session no dispatcher is bound to: the live end of its parent's
// hand-offs, read from the stored rows so it holds after a restart; null when it has no parent or is
// retired (the owner sees its run live), or is a verifier session: its verdict goes to the hub, and
// the lead it hangs from is told of the card's move, not of the verifier's run.
export const parentReceiverOf = async (sessionId: string): Promise<Dispatcher | null> => {
  const session = await Session.findByPk(sessionId, {
    attributes: ['userId', 'parentSessionId', 'retired'],
  });
  if (session === null || session.retired) return null;
  if ((await TaskVerification.count({ where: { sessionId } })) > 0) return null;
  const { userId, parentSessionId } = session;
  if (userId === null || parentSessionId === null) return null;
  return receiverDispatcher(userId, await liveEndStored(parentSessionId));
};

setParentDispatcher(parentReceiverOf);

// Delivers nothing: set in place of the receiver once the session is taken back, so a report still
// owed to it is dropped (reports.ts keeps one dispatcher per session).
const dropped: Dispatcher = { wake: () => undefined };

onTurnEnd(({ sessionId, userId }) => {
  const receiverId = handed.get(sessionId);
  if (receiverId !== undefined) reportTo(sessionId, receiverDispatcher(userId, receiverId));
});

// A session was handed off to its successor (handOff.ts): the hand-overs to it are to the successor
// now, and the session's own hand-over to a receiver is its successor's. The stored rows were moved
// by the same transaction, so restoreHandovers rebuilds exactly this.
export const moveHandovers = (userId: number, fromId: string, toId: string): void => {
  for (const [sessionId, receiverId] of [...handed]) {
    if (receiverId === fromId) {
      handed.set(sessionId, toId);
      reportTo(sessionId, receiverDispatcher(userId, toId));
    }
  }
  const own = handed.get(fromId);
  if (own === undefined) return;
  handed.delete(fromId);
  handed.set(toId, own);
  reportTo(toId, receiverDispatcher(userId, own));
};

// Loads every stored hand-over before the hub answers anything (main.ts); how many it found.
export const restoreHandovers = async (): Promise<number> => {
  const rows = await Session.findAll({
    where: { handedOver: true },
    attributes: ['id', 'userId', 'parentSessionId'],
  });
  for (const { id, userId, parentSessionId } of rows) {
    if (parentSessionId === null || userId === null) continue;
    handed.set(id, parentSessionId);
    reportTo(id, receiverDispatcher(userId, parentSessionId));
  }
  return rows.length;
};

// What the receiver rule reads about the session: the agents whose seats have a delegate line to
// its agent's seat, by id with their names, and the session with every session below it.
interface Eligibility {
  delegators: Map<number, string>;
  below: Set<string>;
}

const BELOW_SQL = `
WITH RECURSIVE "down" AS (
  SELECT "id" FROM "sessions" WHERE "id" = :rootId AND "userId" = :userId
  UNION
  SELECT "s"."id" FROM "sessions" AS "s"
  JOIN "down" ON "s"."parentSessionId" = "down"."id" AND "s"."userId" = :userId
)
SELECT "id" FROM "down"`;

const eligibilityOf = async (userId: number, session: Session): Promise<Eligibility> => {
  const [reach, below] = await Promise.all([
    session.agentId === null ? null : delegatorReach(userId, session.agentId),
    sequelize.query<{ id: string }>(BELOW_SQL, {
      replacements: { rootId: session.id, userId },
      type: QueryTypes.SELECT,
    }),
  ]);
  return {
    delegators: new Map((reach?.targets ?? []).map(({ agentId, name }) => [agentId, name])),
    below: new Set(below.map(({ id }) => id)),
  };
};

// Why the session cannot be handed over at all, or null.
const sessionRefusal = (session: Session): string | null => {
  // a receiver deleted since nulls the parent and leaves the flag, which then means nothing
  if (session.handedOver && session.parentSessionId !== null) {
    return 'This session is already handed over.';
  }
  if (session.parentSessionId !== null) {
    return "This session already has a dispatcher: an agent started it, so it is that agent's.";
  }
  if (session.mode !== 'work') return 'This session is not a work session.';
  return null;
};

// Why the session cannot be handed to this receiver, or null (see the header).
const refusalOf = (
  session: Session,
  { delegators, below }: Eligibility,
  receiver: Session,
): string | null => {
  const refused = sessionRefusal(session);
  if (refused !== null) return refused;
  if (below.has(receiver.id)) {
    return 'That would make a loop: the receiving session is this session or one below it.';
  }
  if (receiver.mode !== 'work') return 'The receiving session is not a work session.';
  if (receiver.agentId === null || !delegators.has(receiver.agentId)) {
    return "The receiving session's agent has no delegate line to this session's agent in the org chart.";
  }
  return null;
};

// The sessions the owner may hand this session to now, newest activity first.
export const findHandoverReceivers = async (
  userId: number,
  sessionId: string,
): Promise<HandoverReceivers> => {
  const session = await ownedSession(userId, sessionId);
  const refused = sessionRefusal(session);
  if (refused !== null) throw conflict(refused);
  const eligibility = await eligibilityOf(userId, session);
  if (eligibility.delegators.size === 0) return { receivers: [] };
  // narrowed to the agents with a line first, which the rule requires anyway
  const candidates = await Session.findAll({
    where: { userId, agentId: [...eligibility.delegators.keys()] },
    order: [
      ['updatedAt', 'DESC'],
      ['id', 'ASC'],
    ],
  });
  const receivers = candidates.filter(
    (candidate) => refusalOf(session, eligibility, candidate) === null,
  );
  const activity = await runActivity(receivers.map(({ id }) => id));
  return {
    receivers: receivers.flatMap(({ id, title, agentId }) => {
      const agentName = agentId === null ? undefined : eligibility.delegators.get(agentId);
      if (agentId === null || agentName === undefined) return [];
      return [
        { sessionId: id, title, agentId, agentName, state: activity.get(id)?.state ?? 'idle' },
      ];
    }),
  };
};

// The hub message the receiver is sent: the session, its agent and its project, and the note.
const noteFor = async (userId: number, session: Session, note: string): Promise<string> => {
  const [agent, project] = await Promise.all([
    session.agentId === null ? null : Agent.findOne({ where: { id: session.agentId, userId } }),
    session.projectId === null
      ? null
      : Project.findOne({ where: { id: session.projectId, userId } }),
  ]);
  return handoverMessage(
    {
      id: session.id,
      title: session.title,
      agentName: agent?.name ?? 'unknown',
      // null: a session started with no project, which the note says in place of a name
      projectName: session.noProject ? null : (project?.name ?? 'unknown'),
    },
    note,
  );
};

// Hands the owner's session to the receiving session with a note (see the header).
export const handOverSession = async (
  userId: number,
  sessionId: string,
  input: unknown,
): Promise<SessionView> => {
  const { toSessionId, note } = v.parse(HandoverBodySchema, input);
  await inHandoverOrder(userId, async () => {
    const session = await ownedSession(userId, sessionId);
    const receiver = await ownedSession(userId, toSessionId);
    const refused = refusalOf(session, await eligibilityOf(userId, session), receiver);
    if (refused !== null) throw conflict(refused);
    const message = await noteFor(userId, session, note);
    await Session.update(
      { parentSessionId: receiver.id, handedOver: true },
      { where: { id: session.id, userId }, silent: true },
    );
    handed.set(session.id, receiver.id);
    reportTo(session.id, receiverDispatcher(userId, receiver.id));
    toReceiver(userId, receiver.id, message, null);
    publishSessionAndAbove(session.id);
  });
  return findSession(userId, sessionId);
};

// Takes the owner's session back from the session it was handed to (see the header).
export const takeBackSession = async (userId: number, sessionId: string): Promise<SessionView> => {
  await inHandoverOrder(userId, async () => {
    const session = await ownedSession(userId, sessionId);
    const receiverId = session.handedOver ? session.parentSessionId : null;
    if (receiverId === null) throw conflict('This session is not handed over.');
    await Session.update(
      { parentSessionId: null, handedOver: false },
      { where: { id: session.id, userId }, silent: true },
    );
    handed.delete(session.id);
    reportTo(session.id, dropped);
    for (const question of questionsFor(receiverId)) {
      if (question.askerId === session.id) withdrawQuestion(question.id, true);
    }
    const report: AgentReport = {
      sessionId: session.id,
      ended: 'stopped',
      interruptions: 0,
      reply: TAKEN_BACK_REPLY,
      error: null,
      errorKind: null,
      runMs: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      backBrief: false,
      context: null,
    };
    if (!reportToWaits(report)) toReceiver(userId, receiverId, wakeUpMessage(report), session.id);
    publishFlow(userId, {
      type: 'flow',
      fromSessionId: session.id,
      toSessionId: receiverId,
      line: 'delegate',
      what: 'failure',
    });
    publishSessionUpdated(userId, session.id);
    publishSessionAndAbove(receiverId);
  });
  return findSession(userId, sessionId);
};
