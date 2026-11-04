import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import type Task from '../../database/models/Task';
import { briefLeadsOf } from '../board/backbrief';
import { blockUnfinished } from '../board/moves';
import { onPlanFinished } from '../board/plans';
import type { FinishedPlan } from '../board/plans';
import { planWatchers, sightsOf, watchersOf } from '../board/watches';
import type { Watcher } from '../board/watches';
import { onBoardChanges } from '../board/write';
import type { BoardChange } from '../board/write';
import { delegatorReach } from '../org/reach';
import { confirmationOf, heldPlanners } from '../planning/lookups';
import { sendHubMessage } from './dispatch';
import {
  boardAnswerMessage,
  boardNoticeMessage,
  boardWakeMessage,
  endOfTaskMessage,
  heldPlanWakeMessage,
  planWakeMessage,
} from './hubMessage';
import type { BoardWakeLine } from './hubMessage';
import { noteWatchWake, onSettledHolding } from './reports';
import type { SettledHow } from './reports';

/*
 * What the task board sends into sessions (.claude/plans/board-contract.md, "Watches and the
 * end-of-task gate"). Both go the way a wake-up does (dispatch.ts sendHubMessage): into the
 * session's running run, else starting one, held while it is paused. Neither is waited on, so a
 * session that cannot take one fails nothing; a session deleted since takes its watches with it.
 *
 * A card blocked on a lead's answer to its worker's backbrief (board/backbrief.ts) adds, for each
 * watcher whose agent leads the card's assignee, a line on how to answer it, as a planning session's
 * confirmation card does for the planner's leads.
 *
 * The owner's answer to a wait on them (board/moves.ts askerOf) wakes the session that blocked the
 * card, watching it or not, with a message carrying their reason; that session gets it instead of
 * the watcher line for the same move, never both. A move's notice (an acceptance check run that
 * failed, board/checks.ts) reaches its one session the same way.
 *
 * Wake on change: after a board write commits (board/write.ts onBoardChanges), every session
 * watching a card it changed, through the card or its plan (board/watches.ts), and whose agent sees
 * the card then, gets one message for the write, a line per change: a status change from any actor
 * (the owner, an agent, the hub), or a card flagged by a dependency's drop. The session that made
 * the change is not woken by it. When the session that held a changed card is busy, the sessions
 * those wake-ups were confirmed sent to (the send resolved) are noted for its next settle
 * (reports.ts noteWatchWake), which spares the report only to a dispatcher among them.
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
 * run was stopped (the owner's cancel, stop_agent, an interrupt that ended it) or of a paused session
 * asks nothing and blocks nothing, and forgets the session's asks, so the gate starts over at the
 * next normal settle. A settle that ran nothing is no settle here either. When the ask or the block
 * fails, the settle's report, spared until then, goes to the dispatcher after all (reports.ts), so it
 * is not lost with the failure.
 *
 * Which cards were asked about is process memory, keyed by session, each card with the time it
 * last changed status: a card that left inProgress and came back is a new tenure and asked afresh.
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

const gate = (
  sessionId: string,
  cards: ReadonlyArray<Task>,
  how: SettledHow,
  spared: (() => void) | null,
): void => {
  // A gate step that failed leaves the dispatcher unreached by the block that would have reached its
  // watch, so the report spared for the held card goes to it instead.
  const lost =
    (what: string) =>
    (error: unknown): void => {
      failed(what)(error);
      spared?.();
    };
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
      lost(`Blocking card ${card.id} that session ${sessionId} left unfinished failed`),
    );
  }
  const [first] = toAsk;
  if (first === undefined) return;
  sendHubMessage(first.userId, sessionId, endOfTaskMessage(toAsk), null).catch(
    lost(`Asking session ${sessionId} to set its card's status failed`),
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

// How a planning session's card is answered, for the lead it was filed for: a card blocked on a
// session's confirmation, worked out once for the change and shown only to the watchers whose agent
// leads the planner that filed it. The planner itself, and any other agent watching the card, are
// not told how to answer it. Null for any other move.
const confirmFor = async (
  userId: number,
  change: BoardChange,
): Promise<{ planSessionId: number; waitsOn: string; leads: Set<number> } | null> => {
  if (change.kind !== 'moved' || change.to !== 'blocked') return null;
  const found = await confirmationOf(userId, change.taskId);
  if (found === null) return null;
  const { targets } = await delegatorReach(userId, found.agentId);
  return {
    planSessionId: found.planSessionId,
    waitsOn: found.waitsOn,
    leads: new Set(targets.map((target) => target.agentId)),
  };
};

// A wake line with how to answer the card added for a watcher whose agent is asked: a planning
// session's lead (confirm) or a lead of a worker whose backbrief waits (brief).
const answerHow = (
  line: BoardWakeLine,
  watcher: Watcher,
  confirm: Awaited<ReturnType<typeof confirmFor>>,
  briefLeads: ReadonlySet<number> | null,
): BoardWakeLine => {
  if (confirm?.leads.has(watcher.agentId) === true) {
    return { ...line, confirm: { planSessionId: confirm.planSessionId, waitsOn: confirm.waitsOn } };
  }
  return briefLeads?.has(watcher.agentId) === true ? { ...line, brief: true } : line;
};

const agentNames = async (
  userId: number,
  changes: ReadonlyArray<BoardChange>,
): Promise<Map<number, string>> => {
  const ids = changes.flatMap(({ actor }) => (actor.kind === 'agent' ? [actor.agentId] : []));
  if (ids.length === 0) return new Map();
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId, id: { [Op.in]: [...new Set(ids)] } },
  });
  return new Map(agents.map((agent) => [agent.id, agent.name]));
};

// Wakes the watchers; answers the cards each session was sent, by session, once those sends have
// resolved. A send that failed leaves its session out: it was not confirmed woken.
const wake = async (
  userId: number,
  changes: ReadonlyArray<BoardChange>,
): Promise<Map<string, Set<number>>> => {
  const byCard = await watchersOf(userId, changes);
  const all = [...byCard.values()].flat();
  const answers = changes.flatMap((change) =>
    change.kind === 'moved' && change.answers !== null ? [{ change, ...change.answers }] : [],
  );
  const notices = changes.flatMap((change) =>
    change.kind === 'moved' && change.notice !== null ? [{ change, ...change.notice }] : [],
  );
  if (all.length === 0 && answers.length === 0 && notices.length === 0) return new Map();
  const [sights, names] = await Promise.all([
    sightsOf(
      userId,
      all.map((watcher) => watcher.agentId),
    ),
    agentNames(userId, changes),
  ]);
  const lines = new Map<string, Array<BoardWakeLine>>();
  for (const change of changes) {
    const { actor } = change;
    const watchers = byCard.get(change.taskId) ?? [];
    const confirm = watchers.length === 0 ? null : await confirmFor(userId, change);
    const briefLeads =
      watchers.length === 0 || change.kind !== 'moved' || change.to !== 'blocked'
        ? null
        : await briefLeadsOf(userId, change.taskId);
    for (const watcher of watchers) {
      if (actor.kind === 'agent' && actor.sessionId === watcher.sessionId) continue;
      // the asker is sent the answer below, not a second message for the same move
      if (answers.some((a) => a.change === change && a.sessionId === watcher.sessionId)) continue;
      // so is the session a notice goes to
      if (notices.some((n) => n.change === change && n.sessionId === watcher.sessionId)) continue;
      if (sights.get(watcher.agentId)?.has(change.taskId) !== true) continue;
      const own = lines.get(watcher.sessionId) ?? [];
      own.push(
        answerHow(lineOf(change, watcher, byText(change, names)), watcher, confirm, briefLeads),
      );
      lines.set(watcher.sessionId, own);
    }
  }
  const sending = [
    ...[...lines].map(([sessionId, own]) => ({
      sessionId,
      text: boardWakeMessage(own),
      cards: own.map((line) => line.id),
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
      cards: [change.taskId],
    })),
    ...notices.map(({ change, sessionId, text }) => ({
      sessionId,
      text: boardNoticeMessage(text),
      cards: [change.taskId],
    })),
  ];
  const sent = await Promise.all(
    sending.map(async ({ sessionId, text, cards }) => {
      try {
        await sendHubMessage(userId, sessionId, text, null);
        return [sessionId, new Set(cards)] as const;
      } catch (error) {
        failed(`Waking session ${sessionId} with a board change failed`)(error);
        return null;
      }
    }),
  );
  const woken = new Map<string, Set<number>>();
  for (const [sessionId, cards] of sent.filter((entry) => entry !== null)) {
    woken.set(sessionId, new Set([...(woken.get(sessionId) ?? []), ...cards]));
  }
  return woken;
};

// The sessions a wake-up for any of these cards was confirmed sent to.
const wokenFor = async (
  cards: ReadonlyArray<number>,
  woken: Promise<Map<string, Set<number>>>,
): Promise<Set<string>> =>
  new Set(
    [...(await woken)]
      .filter(([, sent]) => cards.some((id) => sent.has(id)))
      .map(([sessionId]) => sessionId),
  );

const noteHolders = (
  changes: ReadonlyArray<BoardChange>,
  woken: Promise<Map<string, Set<number>>>,
): void => {
  const held = new Map<string, Array<number>>();
  for (const change of changes) {
    if (change.kind !== 'moved' || change.heldBy === null) continue;
    held.set(change.heldBy, [...(held.get(change.heldBy) ?? []), change.taskId]);
  }
  // A failed wake counts as no wake: the report then goes out, and the rejection never escapes
  // unhandled (noteWatchWake may drop the promise when the holder is idle).
  for (const [heldBy, cards] of held) {
    noteWatchWake(
      heldBy,
      wokenFor(cards, woken).catch(() => new Set<string>()),
    );
  }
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

let watching = false;

// Registers both when the app is built (transport/app.ts); a second app in one process adds nothing.
export const watchTaskBoard = (): void => {
  if (watching) return;
  watching = true;
  onBoardChanges((userId, changes) => {
    const woken = wake(userId, changes);
    woken.catch(failed(`Waking the watchers of user ${userId} failed`));
    noteHolders(changes, woken);
  });
  onPlanFinished((userId, plan) => {
    wakePlanWatchers(userId, plan).catch(failed(`Waking the watchers of plan ${plan.id} failed`));
  });
  onSettledHolding(gate);
};
