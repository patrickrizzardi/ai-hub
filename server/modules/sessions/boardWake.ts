import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import type Task from '../../database/models/Task';
import { startAar } from '../board/aar';
import { blockUnfinished } from '../board/moves';
import { onPlanFinished } from '../board/plans';
import { onTimeBoxHit } from '../board/triggers';
import type { FinishedPlan } from '../board/plans';
import { planWatchers, sightsOf, watchersOf } from '../board/watches';
import type { Watcher } from '../board/watches';
import { onBoardChanges } from '../board/write';
import type { BoardChange } from '../board/write';
import { heldPlanners } from '../planning/lookups';
import { escapePromptText } from '../notes/promptText';
import { sendHubMessage } from './dispatch';
import {
  aarWakeMessage,
  boardAnswerMessage,
  boardWakeMessage,
  cardReassignedMessage,
  endOfTaskMessage,
  heldPlanWakeMessage,
  planWakeMessage,
} from './hubMessage';
import type { BoardWakeLine } from './hubMessage';
import { watchCardAnswers } from './planChat';
import { onSettledHolding } from './reports';
import type { SettledHow } from './reports';
import { watchObservers } from '../observers/trigger';
import { watchVerifiers } from './verifiers';

/*
 * What the task board sends into sessions: watch wake-ups and the end-of-task gate. Both go the way a wake-up does (dispatch.ts sendHubMessage): into the
 * session's running run, else starting one, held while it is paused. Neither is waited on, so a
 * session that cannot take one fails nothing; a session deleted since takes its watches with it.
 *
 * The owner's answer to a wait on them (board/moves.ts askerOf) wakes the session that blocked the
 * card, watching it or not, with a message carrying their reason; that session gets it instead of
 * the watcher line for the same move, never both.
 *
 * Wake on change: after a board write commits (board/write.ts onBoardChanges), every session
 * watching a card it changed, through the card or its plan (board/watches.ts), and whose agent sees
 * the card then, gets one message for the write, a line per change: a status change from any actor
 * (the owner, an agent, the hub), or a card flagged by a dependency's drop. The session that made
 * the change is not woken by it. A watcher that is also the dispatcher of the session holding the
 * card is sent that session's report as well (reports.ts): the wake-up says how the card went, the
 * report says how the run ended, and neither stands in for the other.
 *
 * A plan finishing: when the owner moves a plan itself into done or cancelled (board/plans.ts
 * onPlanFinished), every session watching that plan gets one message saying so. A run whose planning
 * sessions held their commit on the plan (planning/rapid.ts finishFirst, planning/sessions.ts
 * heldPlanners) gets one message naming those sessions instead, watching the plan or not; it holds
 * no watch for the hold, so no card change in that plan wakes it.
 *
 * The end-of-task gate: when a session settles still holding cards (reports.ts onSettledHolding),
 * the hub asks it once to set a status. If it settles again with a card it was asked about still
 * inProgress and untouched since the ask, the hub moves that card to blocked (blockedBy lead,
 * board/moves.ts blockUnfinished), which wakes the card's watchers like any move. A settle holding
 * nothing forgets the session's asks. A stop beats the gate, and so does a pause: a settle whose last
 * run was stopped (the owner's cancel, kill_agent, an interrupt that ended it) or of a paused session
 * asks nothing and blocks nothing, and forgets the session's asks, so the gate starts over at the
 * next normal settle. A settle that ran nothing is no settle here either. The settle's report goes
 * to the dispatcher whatever the gate does (reports.ts).
 *
 * Which cards were asked about is process memory, keyed by session, each card with the time it
 * last changed status: a card that left inProgress and came back is a new tenure and asked afresh.
 * A spike's time box running out (board/triggers.ts onTimeBoxHit) wakes the session holding the
 * card with "time box hit: apply the fallback: <fallback>". The verifier launches and their
 * settles are sessions/verifiers.ts, registered here with the rest.
 *
 * The after action review (board/aar.ts): when a board write leaves a plan with every card done or
 * cancelled, the session of the planning run that made the plan gets one message with the review's
 * pack and questions, whoever closed the last card. Once per plan: the plan's aarStartedAt is claimed
 * before the send, so a failed send is logged and not retried (the leader reads the pack with
 * read_aar_pack).
 *
 * A restart forgets the asks, which costs at most one more ask per held card before the block,
 * never a loop: the next settle after that ask blocks. A column would survive that but needs a
 * migration for what is one message.
 */

const asked = new Map<string, Map<number, number>>();

const tenure = (card: Task): number => card.statusChangedAt.getTime();

const failed =
  (what: string) =>
  (error: unknown): void => {
    console.error(what, error);
  };

// The wakes a board change set off, from the change until their messages are handed to the
// sessions; settleHubWork (test/settleHubWork.ts) waits on them.
const wakesRunning = new Set<Promise<void>>();

export const boardWakesInFlight = (): Array<Promise<void>> => [...wakesRunning];

const trackWake = (what: string, work: Promise<unknown>): void => {
  const tracked: Promise<void> = work
    .then(() => undefined, failed(what))
    .finally(() => wakesRunning.delete(tracked));
  wakesRunning.add(tracked);
};

const gate = (sessionId: string, cards: ReadonlyArray<Task>, how: SettledHow): void => {
  if (how !== 'normal') {
    asked.delete(sessionId);
    return;
  }
  const before = asked.get(sessionId);
  const toBlock = cards.filter((card) => before?.get(card.id) === tenure(card));
  const toAsk = cards.filter((card) => !toBlock.includes(card));
  if (toAsk.length === 0) asked.delete(sessionId);
  else asked.set(sessionId, new Map(toAsk.map((card) => [card.id, tenure(card)])));
  for (const card of toBlock) {
    blockUnfinished(card.userId, card.id, sessionId).catch(
      failed(`Blocking card ${card.id} that session ${sessionId} left unfinished failed`),
    );
  }
  const [first] = toAsk;
  if (first === undefined) return;
  sendHubMessage(first.userId, sessionId, endOfTaskMessage(toAsk), null).catch(
    failed(`Asking session ${sessionId} to set its card's status failed`),
  );
};

// Who made a change, in the words a wake-up uses.
const byText = (change: BoardChange, names: Map<number, string>): string => {
  const { actor } = change;
  if (actor.kind === 'owner') return 'the user';
  if (actor.kind === 'hub') return 'the hub';
  return `agent ${names.get(actor.agentId) ?? `#${actor.agentId}`} (session ${actor.sessionId})`;
};

const lineOf = (change: BoardChange, watcher: Watcher, by: string): BoardWakeLine => {
  const base = {
    id: change.taskId,
    title: change.title,
    via: watcher.via.kind === 'task' ? 'card' : `plan ${watcher.via.id}`,
    by,
  };
  return change.kind === 'moved'
    ? { ...base, kind: 'moved', from: change.from, to: change.to, reason: change.note }
    : {
        ...base,
        kind: 'flagged',
        dependencyId: change.dependencyId,
        dependencyStatus: change.dependencyStatus,
      };
};

const agentNames = async (
  userId: number,
  changes: ReadonlyArray<BoardChange>,
): Promise<Map<number, string>> => {
  const ids = changes.flatMap((change) => {
    const newAssignee = change.kind === 'moved' ? change.reassignedTo?.agentId : undefined;
    return [
      ...(change.actor.kind === 'agent' ? [change.actor.agentId] : []),
      ...(newAssignee === undefined || newAssignee === null ? [] : [newAssignee]),
    ];
  });
  if (ids.length === 0) return new Map();
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId, id: { [Op.in]: [...new Set(ids)] } },
  });
  // escaped here, the one place the wake-ups take an agent's name from, as another agent wrote it
  return new Map(agents.map((agent) => [agent.id, escapePromptText(agent.name)]));
};

const wake = async (userId: number, changes: ReadonlyArray<BoardChange>): Promise<void> => {
  const byCard = await watchersOf(userId, changes);
  const all = [...byCard.values()].flat();
  const answers = changes.flatMap((change) =>
    change.kind === 'moved' && change.answers !== null ? [{ change, ...change.answers }] : [],
  );
  // the session that held a reassigned card: told it lost the card, watching it or not
  const reassigns = changes.flatMap((change) =>
    change.kind === 'moved' && change.reassignedTo !== null && change.heldBy !== null
      ? [{ change, sessionId: change.heldBy, reassignedTo: change.reassignedTo }]
      : [],
  );
  if (all.length === 0 && answers.length === 0 && reassigns.length === 0) return;
  const [sights, names] = await Promise.all([sightsOf(userId, all), agentNames(userId, changes)]);
  const lines = new Map<string, Array<BoardWakeLine>>();
  for (const change of changes) {
    const { actor } = change;
    for (const watcher of byCard.get(change.taskId) ?? []) {
      if (actor.kind === 'agent' && actor.sessionId === watcher.sessionId) continue;
      // the asker is sent the answer below, not a second message for the same move
      if (answers.some((a) => a.change === change && a.sessionId === watcher.sessionId)) continue;
      // the holder is told it lost the card below, not a second message for the same move
      if (reassigns.some((r) => r.change === change && r.sessionId === watcher.sessionId)) continue;
      if (sights.get(watcher.sessionId)?.has(change.taskId) !== true) continue;
      const own = lines.get(watcher.sessionId) ?? [];
      own.push(lineOf(change, watcher, byText(change, names)));
      lines.set(watcher.sessionId, own);
    }
  }
  const sending = [
    ...[...lines].map(([sessionId, own]) => ({
      sessionId,
      text: boardWakeMessage(own),
    })),
    ...reassigns
      .filter(
        ({ change, sessionId }) =>
          !(change.actor.kind === 'agent' && change.actor.sessionId === sessionId),
      )
      .map(({ change, sessionId, reassignedTo }) => ({
        sessionId,
        text: cardReassignedMessage({
          id: change.taskId,
          title: change.title,
          assignee:
            reassignedTo.agentId === null
              ? null
              : (names.get(reassignedTo.agentId) ?? `agent #${reassignedTo.agentId}`),
          by: byText(change, names),
        }),
      })),
    ...answers.map(({ change, sessionId, handedBack, decision, note }) => ({
      sessionId,
      text: boardAnswerMessage({
        id: change.taskId,
        title: change.title,
        to: change.to,
        reason: change.note,
        decision,
        note,
        handedBack,
      }),
    })),
  ];
  await Promise.all(
    sending.map(async ({ sessionId, text }) =>
      sendHubMessage(userId, sessionId, text, null).catch(
        failed(`Waking session ${sessionId} with a board change failed`),
      ),
    ),
  );
};

const wakePlanWatchers = async (userId: number, plan: FinishedPlan): Promise<void> => {
  const [watchers, held] = await Promise.all([
    planWatchers(userId, plan.id),
    heldPlanners(userId, plan.id),
  ]);
  const holds = new Map<string, Array<number>>();
  for (const { sessionId, planSessionId } of held) {
    holds.set(sessionId, [...(holds.get(sessionId) ?? []), planSessionId]);
  }
  const watchText = planWakeMessage(plan);
  const texts = new Map<string, string>([
    ...watchers.filter((sessionId) => !holds.has(sessionId)).map((id) => [id, watchText] as const),
    ...[...holds].map(
      ([id, planSessionIds]) => [id, heldPlanWakeMessage(plan, planSessionIds)] as const,
    ),
  ]);
  await Promise.all(
    [...texts].map(async ([sessionId, text]) =>
      sendHubMessage(userId, sessionId, text, null).catch(
        failed(`Waking session ${sessionId} with plan ${plan.id} finishing failed`),
      ),
    ),
  );
};

// Starts the review of each plan a write closed the last card of, once each.
const wakeLeaders = async (userId: number, changes: ReadonlyArray<BoardChange>): Promise<void> => {
  const plans = new Map<number, string>();
  for (const change of changes) {
    if (change.planId === null || change.kind !== 'moved') continue;
    if (change.to === 'done' || change.to === 'cancelled') plans.set(change.planId, change.title);
  }
  await Promise.all(
    [...plans.keys()].map(async (planId) => {
      const started = await startAar(userId, planId);
      if (started === null) return;
      await sendHubMessage(
        userId,
        started.sessionId,
        aarWakeMessage({ id: planId, title: started.title }, started.text),
        null,
      );
    }),
  );
};

let watching = false;

// Registers both when the app is built (transport/app.ts); a second app in one process adds nothing.
export const watchTaskBoard = (): void => {
  if (watching) return;
  watching = true;
  onBoardChanges((userId, changes) => {
    trackWake(`Waking the watchers of user ${userId} failed`, wake(userId, changes));
    trackWake(
      `Starting the after action review for user ${userId} failed`,
      wakeLeaders(userId, changes),
    );
  });
  onPlanFinished((userId, plan) => {
    trackWake(`Waking the watchers of plan ${plan.id} failed`, wakePlanWatchers(userId, plan));
  });
  onSettledHolding(gate);
  onTimeBoxHit(({ userId, sessionId, taskId, title, fallback }) => {
    trackWake(
      `Waking session ${sessionId} for card ${taskId}'s time box failed`,
      sendHubMessage(
        userId,
        sessionId,
        `Card #${taskId} "${escapePromptText(title)}": time box hit: apply the fallback: ${escapePromptText(fallback)}`,
        null,
      ),
    );
  });
  watchVerifiers();
  watchObservers();
  watchCardAnswers();
};
