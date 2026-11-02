import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import type Task from '../../database/models/Task';
import { blockUnfinished } from '../board/moves';
import { sightsOf, watchersOf } from '../board/watches';
import type { Watcher } from '../board/watches';
import { onBoardChanges } from '../board/write';
import type { BoardChange } from '../board/write';
import { sendHubMessage } from './dispatch';
import { boardWakeMessage, endOfTaskMessage } from './hubMessage';
import type { BoardWakeLine } from './hubMessage';
import { noteWatchWake, onSettledHolding } from './reports';
import type { SettledHow } from './reports';

/*
 * What the task board sends into sessions (.claude/plans/board-contract.md, "Watches and the
 * end-of-task gate"). Both go the way a wake-up does (dispatch.ts sendHubMessage): into the
 * session's running run, else starting one, held while it is paused. Neither is waited on, so a
 * session that cannot take one fails nothing; a session deleted since takes its watches with it.
 *
 * Wake on change: after a board write commits (board/write.ts onBoardChanges), every session
 * watching a card it changed, through the card or its plan (board/watches.ts), and whose agent sees
 * the card then, gets one message for the write, a line per change: a status change from any actor
 * (the owner, an agent, the hub), or a card flagged by a dependency's drop. The session that made
 * the change is not woken by it. When the session that held a changed card is busy, whether the
 * wake-up reached that session's dispatcher (its parent) is noted for its next settle
 * (reports.ts noteWatchWake), which then spares the dispatcher the report.
 *
 * The end-of-task gate: when a session settles still holding cards (reports.ts onSettledHolding),
 * the hub asks it once to set a status. If it settles again with a card it was asked about still
 * inProgress and untouched since the ask, the hub moves that card to blocked (blockedBy lead,
 * board/moves.ts blockUnfinished), which wakes the card's watchers like any move. A settle holding
 * nothing forgets the session's asks. A stop beats the gate, and so does a pause: a settle whose last
 * run was stopped (the owner's cancel, stop_agent, an interrupt that ended it) or of a paused session
 * asks nothing and blocks nothing, and forgets the session's asks, so the gate starts over at the
 * next normal settle. A settle that ran nothing is no settle here either.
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
  const ids = changes.flatMap(({ actor }) => (actor.kind === 'agent' ? [actor.agentId] : []));
  if (ids.length === 0) return new Map();
  const agents = await Agent.findAll({
    attributes: ['id', 'name'],
    where: { userId, id: { [Op.in]: [...new Set(ids)] } },
  });
  return new Map(agents.map((agent) => [agent.id, agent.name]));
};

// Wakes the watchers; answers the cards each woken session was sent, by session.
const wake = async (
  userId: number,
  changes: ReadonlyArray<BoardChange>,
): Promise<Map<string, Set<number>>> => {
  const byCard = await watchersOf(userId, changes);
  const all = [...byCard.values()].flat();
  if (all.length === 0) return new Map();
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
    for (const watcher of byCard.get(change.taskId) ?? []) {
      if (actor.kind === 'agent' && actor.sessionId === watcher.sessionId) continue;
      if (sights.get(watcher.agentId)?.has(change.taskId) !== true) continue;
      const own = lines.get(watcher.sessionId) ?? [];
      own.push(lineOf(change, watcher, byText(change, names)));
      lines.set(watcher.sessionId, own);
    }
  }
  for (const [sessionId, own] of lines) {
    sendHubMessage(userId, sessionId, boardWakeMessage(own), null).catch(
      failed(`Waking session ${sessionId} with a board change failed`),
    );
  }
  return new Map([...lines].map(([sessionId, own]) => [sessionId, new Set(own.map((l) => l.id))]));
};

// Whether the wake-ups reached the dispatcher of the session that held a changed card.
const reachedDispatcher = async (
  userId: number,
  heldBy: string,
  cards: ReadonlyArray<number>,
  woken: Promise<Map<string, Set<number>>>,
): Promise<boolean> => {
  const [sent, holder] = await Promise.all([
    woken,
    Session.findOne({ attributes: ['parentSessionId'], where: { id: heldBy, userId } }),
  ]);
  const parent = holder?.parentSessionId ?? null;
  if (parent === null) return false;
  return cards.some((id) => sent.get(parent)?.has(id) === true);
};

const noteHolders = (
  userId: number,
  changes: ReadonlyArray<BoardChange>,
  woken: Promise<Map<string, Set<number>>>,
): void => {
  const held = new Map<string, Array<number>>();
  for (const change of changes) {
    if (change.kind !== 'moved' || change.heldBy === null) continue;
    held.set(change.heldBy, [...(held.get(change.heldBy) ?? []), change.taskId]);
  }
  for (const [heldBy, cards] of held) {
    noteWatchWake(
      heldBy,
      reachedDispatcher(userId, heldBy, cards, woken).catch(() => false),
    );
  }
};

let watching = false;

// Registers both when the app is built (transport/app.ts); a second app in one process adds nothing.
export const watchTaskBoard = (): void => {
  if (watching) return;
  watching = true;
  onBoardChanges((userId, changes) => {
    const woken = wake(userId, changes);
    woken.catch(failed(`Waking the watchers of user ${userId} failed`));
    noteHolders(userId, changes, woken);
  });
  onSettledHolding(gate);
};
