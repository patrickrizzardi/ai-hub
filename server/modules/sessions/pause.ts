import type { Transaction } from 'sequelize';
import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubOps, PausedBelow, ResumedBelow } from '../claude/tools/contract';
import { seatCapsOf } from '../org/reach';
import type { SeatCap } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { reachable } from './hubOps';
import { restoreAllPauses } from './pauseAll';
import { reservePlaces } from './places';
import type { HubContext } from './hubOps';
import { ownedSession, publishSessionUpdated } from './sessions';
import { heldCount, holdDeliveries, isPaused, releaseDeliveries, runningTurn } from './turns';
import type { Released } from './turns';

/*
 * Pausing a session: it finishes the run it is in, and then takes nothing new until it is resumed
 * (shared/validation/Session.ts `pause`). Its owner pauses and resumes it over the session socket
 * (transport/ws/sessions.ts); the agent that dispatched it does so with pause_agent and
 * resume_agent (claude/tools/pauseAgent.ts), which reach exactly the sessions stop_agent reaches
 * (hubOps.ts mayAddress).
 *
 * pause_agent and resume_agent go down the tree the way stop_agent does (stop.ts): pausing a
 * session pauses every session below it, at any depth (pauseBelow, which follows the current parent
 * links, so a hand-off's successor is below what its predecessor was), each through
 * the same path as a pause of its own. The sessions pausedBelow paused are listed. Which pause holds
 * a session is its stored `pausedBy` (migration 119): null for a session paused on its own (its
 * owner's pause, or the direct target of a pause_agent), the root's id for one a cascade paused. A
 * session already paused when the cascade reaches it is left as it is, its marker included. Resuming
 * a session resumes exactly the sessions below it whose `pausedBy` is its id, and clears the markers;
 * one paused on its own, or by another root, stays paused, also when that pause lands while the
 * resume is under way (resumeHeldBy). A resume of any one session clears its
 * own marker. The marker is stored because the hub restarts to be redeployed, and a paused
 * hierarchy must come back paused and resumable.
 *
 * A session a paused session dispatches or consults while it finishes its last run is created
 * paused (heldByPausedParent), under the same root, with its first message held; the root's resume
 * starts it. The parent's pause write and the child's insert serialize on the parent's row lock, so
 * no child is created unpaused after the cascade has read its parent's children. A hand-off's successor inherits the pause and the markers that named its predecessor
 * (handOff.ts).
 *
 * The pause is the session's stored flag (migration 43), mirrored in process memory where every
 * delivery to the session checks it (turns.ts holdDeliveries). The flag is written first and the
 * mirror set right after, with nothing awaited between, so the two never disagree; the mirror is
 * loaded from the flags at start (restorePauses), so a restart keeps a paused session paused,
 * while what it held is lost with the process. One session's pauses and resumes run one at a time,
 * in the order they came, and never wait behind its messages, which are handed over in an order of
 * their own (dispatch.ts). Pausing a paused session, and resuming one that is not paused, changes
 * nothing and answers as usual. The flag is written with updatedAt left alone, since updatedAt is
 * the session's last activity. Every pause and resume, the repeats included, then pushes the
 * session's row to the owner's clients (sessions.ts publishSessionUpdated).
 *
 * The owner's pause of every session at once (pauseAll.ts) is separate: it holds a session beside its
 * own pause, and a resume here ends only the session's own, handing nothing over while the owner-wide
 * pause stands (turns.ts releaseDeliveries).
 *
 * A resume that hands the held messages to a new run is that run's start, so through resume_agent
 * it takes a place under the user's width limit and the seat's cap the way a dispatch does
 * (hubOps.ts); the owner's own resume, like the owner's own sends, is not limited.
 */

const order = new Map<string, Promise<void>>();

const inPauseOrder = async <T>(sessionId: string, work: () => Promise<T>): Promise<T> => {
  const result = (order.get(sessionId) ?? Promise.resolve()).then(work);
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (order.get(sessionId) === tail) order.delete(sessionId);
  });
  order.set(sessionId, tail);
  return result;
};

const writePaused = async (
  userId: number,
  sessionId: string,
  paused: boolean,
  pausedBy: string | null,
): Promise<void> => {
  await Session.update({ paused, pausedBy }, { where: { id: sessionId, userId }, silent: true });
};

/*
 * Pauses the user's session (see the header); whether it was paused already. Without `heldBy` it is
 * a pause of its own: any marker is cleared. With `heldBy`, the root of a cascade, a session that is
 * paused already is left untouched, its marker included, and answers already.
 */
export const pauseSession = async (
  userId: number,
  sessionId: string,
  heldBy?: string,
): Promise<{ already: boolean }> => {
  const session = await ownedSession(userId, sessionId);
  const already = await inPauseOrder(session.id, async () => {
    const was = isPaused(session.id);
    if (was && heldBy !== undefined) return true;
    await writePaused(userId, session.id, true, heldBy ?? null);
    holdDeliveries(session.id, userId);
    return was;
  });
  if (!already || heldBy === undefined) publishSessionUpdated(userId, session.id);
  return { already };
};

/*
 * The ids of the sessions whose parent is `parentId`, as the table holds them now, the ones handed
 * off left out. A handed-off session keeps its parent link and its own row, but its successor owns
 * the work: it is the one the parent reaches, and a pause of the old row would only mark a session
 * that is no longer worked with. It is not proven unable to run, since the owner's message to it
 * brings it back (dispatch.ts), so it is left out of the walk instead of marked after the hand-off.
 */
const childIdsOf = async (userId: number, parentId: string): Promise<Array<string>> =>
  (
    await Session.findAll({
      attributes: ['id'],
      where: { userId, parentSessionId: parentId, replacedBySessionId: null },
    })
  ).map(({ id }) => id);

/*
 * Pauses every session below `rootId` that is not paused yet, held by the root (see the header);
 * the ids it paused. The walk goes top-down, and a session's children are read only after its own
 * paused flag is written, which takes the row lock a child's insert holds on its parent
 * (heldByPausedParent): a child committed before the write is in the read, and one created after it
 * reads the flag and is born paused. So one pass leaves no session unpaused, and none is repeated.
 * A session found paused already is not written, its children are born paused, and the walk still
 * goes below it. O(tree size) queries, O(tree size) memory.
 */
const pauseBelow = async (userId: number, rootId: string): Promise<Array<string>> => {
  const seen = new Set<string>([rootId]);
  const paused: Array<string> = [];
  const parents = [rootId];
  for (let parentId = parents.shift(); parentId !== undefined; parentId = parents.shift()) {
    for (const id of await childIdsOf(userId, parentId)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const { already } = await pauseSession(userId, id, rootId);
      if (!already) paused.push(id);
      parents.push(id);
    }
  }
  return paused;
};

/*
 * The pause a session created now under `parentId` is held by, or null when the parent is not
 * paused: the parent's own root when a cascade holds it, else the parent itself. The new session is
 * written paused with that marker and holds its first message (newSession.ts, dispatch.ts). The
 * parent's row is read FOR UPDATE inside the transaction that inserts the child, which serializes
 * the child's creation with the parent's pause write (pauseBelow).
 */
export const heldByPausedParent = async (
  userId: number,
  parentId: string,
  transaction: Transaction,
): Promise<string | null> => {
  const parent = await Session.findOne({
    where: { id: parentId, userId },
    attributes: ['id', 'paused', 'pausedBy'],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (parent === null || !parent.paused) return null;
  return parent.pausedBy ?? parent.id;
};

// Resumes the user's session (see the header): whether it was paused, and what it held.
export const resumeSession = async (
  userId: number,
  sessionId: string,
): Promise<Released & { wasPaused: boolean }> => {
  const session = await ownedSession(userId, sessionId);
  const resumed = await inPauseOrder(session.id, async () => {
    const wasPaused = isPaused(session.id);
    await writePaused(userId, session.id, false, null);
    return { wasPaused, ...releaseDeliveries(session.id) };
  });
  publishSessionUpdated(userId, session.id);
  return resumed;
};

/*
 * Resumes a session below a resumed root, only while the root still holds it: the release is one
 * conditional write, `pausedBy` equal to the root, inside the session's pause order, and its held
 * messages are handed over only when that write changed the row. A pause of the session's own that
 * lands after the resume read its list sets `pausedBy` to null (pauseSession), so the write finds no
 * row, and the session stays paused with its messages waiting. Null then; otherwise what it held.
 */
const resumeHeldBy = async (
  userId: number,
  sessionId: string,
  rootId: string,
): Promise<Released | null> => {
  const resumed = await inPauseOrder(sessionId, async () => {
    const [changed] = await Session.update(
      { paused: false, pausedBy: null },
      { where: { id: sessionId, userId, pausedBy: rootId }, silent: true },
    );
    return changed === 0 ? null : releaseDeliveries(sessionId);
  });
  if (resumed !== null) publishSessionUpdated(userId, sessionId);
  return resumed;
};

// Mirrors every stored pause before the hub answers anything (main.ts); how many it found.
export const restorePauses = async (): Promise<number> => {
  const paused = await Session.findAll({ where: { paused: true }, attributes: ['id', 'userId'] });
  for (const session of paused) {
    if (session.userId !== null) holdDeliveries(session.id, session.userId);
  }
  await restoreAllPauses();
  return paused.length;
};

const notFound = (): HubToolError => new HubToolError('No such session');

const pauseStateOf = (sessionId: string): 'paused' | 'pausing' =>
  runningTurn(sessionId) === undefined ? 'paused' : 'pausing';

// What a session with no seat is held to: nothing (no cap).
const uncappedSeat = (agentId: number | null): SeatCap => ({
  agentId: agentId ?? 0,
  name: '',
  maxRunning: null,
});

/*
 * Resumes each session the root held, one at a time, in the order given. A session whose held
 * messages would start a run takes its place under the user's width limit and its seat's cap first,
 * as the target's resume does (reservePlaces), and gives it back once resumed, since the run is then
 * counted as running; one that finds no place is left paused and held by the root, so a second
 * resume of the root tries it again. A session that is no longer held by the root when its turn
 * comes (its owner paused it meanwhile) is left paused and not listed (resumeHeldBy). Anything else
 * a resume does not touch.
 */
export const resumeHeld = async (
  userId: number,
  rootId: string,
  held: Array<{ id: string; agentId: number | null }>,
): Promise<Array<ResumedBelow>> => {
  const caps = await seatCapsOf(
    userId,
    held.flatMap(({ agentId }) => (agentId === null ? [] : [agentId])),
  );
  const maxRunningSessions = held.length === 0 ? 0 : (await hubSettings()).maxRunningSessions;
  const resumed: Array<ResumedBelow> = [];
  for (const { id, agentId } of held) {
    const waiting = heldCount(id);
    let release = (): void => undefined;
    if (waiting > 0 && runningTurn(id) === undefined) {
      try {
        release = await reservePlaces(
          userId,
          (agentId === null ? undefined : caps.get(agentId)) ?? uncappedSeat(agentId),
          maxRunningSessions,
        );
      } catch (error) {
        if (!(error instanceof HubToolError)) throw error;
        resumed.push({ sessionId: id, state: 'noPlace', held: waiting, reason: error.message });
        continue;
      }
    }
    try {
      const released = await resumeHeldBy(userId, id, rootId);
      if (released !== null) {
        resumed.push({
          sessionId: id,
          state: 'resumed',
          held: released.count,
          started: released.started,
        });
      }
    } finally {
      release();
    }
  }
  return resumed;
};

// pause_agent and resume_agent, bound to the calling session like the rest of its hub ops.
export const pauseOps = (
  caller: Pick<HubContext, 'userId' | 'sessionId' | 'agentId'>,
): Pick<HubOps, 'pause' | 'resume'> => ({
  pause: async (sessionId) => {
    if ((await reachable(caller, sessionId)) === null) throw notFound();
    const id = sessionId.toLowerCase();
    const { already } = await pauseSession(caller.userId, id);
    const below = (await pauseBelow(caller.userId, id)).map((belowId): PausedBelow => ({
      sessionId: belowId,
      pause: pauseStateOf(belowId),
    }));
    return { sessionId: id, pause: pauseStateOf(id), already, below };
  },
  resume: async (sessionId) => {
    const seat = await reachable(caller, sessionId);
    if (seat === null) throw notFound();
    const id = sessionId.toLowerCase();
    const starts = heldCount(id) > 0 && runningTurn(id) === undefined;
    const release = starts
      ? await reservePlaces(caller.userId, seat, (await hubSettings()).maxRunningSessions)
      : (): void => undefined;
    // the place is given back before the sessions below take theirs: the run it started is then
    // counted as running
    const own = await resumeSession(caller.userId, id).finally(release);
    // read after the target is resumed: a session created under it from here on is not paused, and
    // one created paused before is in the list, so none is left held by a root that is resumed
    const held = await Session.findAll({
      where: { userId: caller.userId, paused: true, pausedBy: id },
      attributes: ['id', 'agentId'],
    });
    const below = await resumeHeld(caller.userId, id, held);
    return own.wasPaused
      ? { sessionId: id, state: 'resumed', held: own.count, started: own.started, below }
      : { sessionId: id, state: 'notPaused', below };
  },
});
