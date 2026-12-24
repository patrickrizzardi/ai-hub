import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubOps, PausedBelow, ResumedBelow } from '../claude/tools/contract';
import { seatCapsOf } from '../org/reach';
import type { SeatCap } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { controllable } from './hubOps';
import { interruptAndHold, pauseAtToolBoundary } from './holdInterrupt';
import { isHeld, placeHold, releaseHold } from './holdRules';
import type { HoldFlags, Release } from './holdRules';
import { reservePlaces } from './places';
import { swallowReports } from './swallowReports';
import type { HubContext } from './hubOps';
import { ownedSession, publishSessionUpdated } from './sessions';
import { dropHeld, heldByOwner, heldCount, holdDeliveries, runningTurn } from './turns';
import { releaseDeliveries } from './heldHandOver';
import type { Released } from './heldHandOver';
import { ensureHeldStarter } from './heldRestore';

/*
 * Holding a session: it takes nothing new until it is released (shared/validation/Session.ts `pause`,
 * shared/validation/AgentControls.ts for the three verbs). A session carries up to two holds, each
 * recorded by who set it (holdRules.ts): the owner's, set from his per-agent Pause or Stop
 * (controls.ts) over REST, or the session socket's pause; and an agent's, set by a lead with
 * pause_agent or stop_agent (claude/tools/pauseAgent.ts, stopAgent.ts), which reach exactly the
 * sessions kill_agent reaches (hubOps.ts controllable). The owner's hold is released only by the owner
 * (controls.ts, the socket's resume, Resume all); the agent's by any lead above the session or the
 * owner; and while the owner holds, a lead's message, dispatch or resume_agent starts nothing, the
 * lead's own hold being released all the same (turns.ts releaseDeliveries).
 *
 * pause_agent, stop_agent and resume_agent go down the tree the way kill_agent does (kill.ts): holding
 * a session holds every session below it, at any depth (pauseBelow, which follows the current parent
 * links, so a hand-off's successor is below what its predecessor was), each through the same path as a
 * hold of its own. The sessions pauseBelow held are listed. Which agent hold holds a session is its
 * stored `pausedBy` (migration 119): null for a hold set directly on the session, the root's id for
 * one a cascade set; `pausedByAgentId` (migration 126) is the agent that set it. A session that
 * already carries an agent hold when the cascade reaches it is left as it is, its marker included.
 * Resuming a session releases exactly the agent holds below it whose `pausedBy` is its id and clears
 * the markers; one held on its own, or by another root, stays held, also when that hold lands while
 * the resume is under way (resumeHeldBy). The marker is stored because the hub restarts to be
 * redeployed, and a held hierarchy must come back held and resumable.
 *
 * A session an agent-held session dispatches or consults while it finishes its last run is created held
 * (heldByPausedParent), under the same root, with its first message waiting; the release starts it.
 * The parent's hold write and the child's insert serialize on the parent's row lock, so no child is
 * created without it after the cascade has read its parent's children. A session the owner's own
 * per-session hold stands on is not inherited: its dispatched sessions run.
 * A hand-off's successor inherits the holds and the markers that named its predecessor (handOff.ts).
 *
 * The holds are the session's stored flags (migrations 43 and 126), mirrored in process memory where
 * every delivery to the session checks them (turns.ts holdDeliveries). The flags are written first
 * and the mirror set right after, with nothing awaited between, so the two never disagree; the
 * mirror is loaded from the flags at start (restorePauses), so a restart keeps a held session held
 * (a session that is not held, whose run the restart cut, starts again by itself, restartResume.ts),
 * and heldRestore.ts gives it back what it held. One session's holds and releases run one at a time, in
 * the order they came, and never wait behind its messages, which are handed over in an order of their
 * own (dispatch.ts). Holding a held session, and releasing one that is not held, changes nothing and
 * answers as usual. The flags are written with updatedAt left alone, since updatedAt is the
 * session's last activity. Every hold and release, the repeats included, then pushes the session's
 * row to the owner's clients (sessions.ts publishSessionUpdated).
 *
 * The owner's hold of every session at once (pauseAll.ts) is separate: it holds a session beside
 * these, and a release here hands nothing over while it stands (turns.ts releaseDeliveries).
 *
 * A release that hands the held messages to a new run is that run's start, so through resume_agent
 * it takes a place under the user's width limit and the seat's cap the way a dispatch does
 * (hubOps.ts); the owner's own release, like the owner's own sends, is not limited.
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

// A session's holds as stored: which stand, the cascade root of the agent's, the agent that set it,
// and whether a Stop set the hold.
export interface StoredHold {
  flags: HoldFlags;
  root: string | null;
  agentId: number | null;
  stopped: boolean;
}

const HOLD_ATTRIBUTES = [
  'paused',
  'pausedBy',
  'ownerHold',
  'agentHold',
  'pausedByAgentId',
  'holdStopped',
] as const;

const storedHoldOf = (row: Pick<Session, (typeof HOLD_ATTRIBUTES)[number]>): StoredHold => ({
  flags: { owner: row.ownerHold, agent: row.agentHold },
  root: row.pausedBy,
  agentId: row.pausedByAgentId,
  stopped: row.holdStopped,
});

const readHold = async (userId: number, sessionId: string): Promise<StoredHold> => {
  const row = await Session.findOne({
    where: { id: sessionId, userId },
    attributes: [...HOLD_ATTRIBUTES],
  });
  if (row === null) throw new HubToolError('No such session');
  return storedHoldOf(row);
};

// What the stored columns hold for these holds; `paused` is true while either stands, and a hold
// that is gone leaves no marker, agent or stop behind.
const columnsOf = ({
  flags,
  root,
  agentId,
  stopped,
}: StoredHold): Pick<
  Session,
  'paused' | 'ownerHold' | 'agentHold' | 'pausedBy' | 'pausedByAgentId' | 'holdStopped'
> => ({
  paused: isHeld(flags),
  ownerHold: flags.owner,
  agentHold: flags.agent,
  pausedBy: flags.agent ? root : null,
  pausedByAgentId: flags.agent ? agentId : null,
  holdStopped: isHeld(flags) && stopped,
});

const writeHold = async (userId: number, sessionId: string, hold: StoredHold): Promise<void> => {
  await Session.update(columnsOf(hold), { where: { id: sessionId, userId }, silent: true });
};

// Who sets a hold: the owner, or the agent whose tool call it is.
export type HoldSetter = { by: 'owner' } | { by: 'agent'; agentId: number };

// How a hold is set beyond who sets it: the root of the cascade it is part of (an agent's hold),
// and whether it comes from a Stop.
export interface HoldHow {
  root?: string;
  stopped?: boolean;
}

/*
 * Holds the user's session on `setter`'s account (see the header); whether that hold stood already.
 * An agent's hold set directly clears any marker; with `how.root`, the root of a cascade, a session
 * that carries an agent hold already is left untouched, its marker included, and answers already.
 * A Stop marks the hold as a stop, and a hold that was a stop stays one. A Stop landing on a hold that
 * stood as a Pause changes it, so that answers not already.
 */
export const pauseSession = async (
  userId: number,
  sessionId: string,
  setter: HoldSetter,
  how: HoldHow = {},
): Promise<{ already: boolean }> => {
  const session = await ownedSession(userId, sessionId);
  const already = await inPauseOrder(session.id, async () => {
    const stored = await readHold(userId, session.id);
    const was = stored.flags[setter.by];
    if (was && how.root !== undefined) return true;
    const flags = placeHold(stored.flags, setter.by);
    const agent = setter.by === 'agent';
    const upgradedToStop = how.stopped === true && !stored.stopped;
    await writeHold(userId, session.id, {
      flags,
      root: agent ? (how.root ?? null) : stored.root,
      agentId: agent ? setter.agentId : stored.agentId,
      stopped: stored.stopped || how.stopped === true,
    });
    holdDeliveries(session.id, userId, setter.by);
    return was && !upgradedToStop;
  });
  if (!already || how.root === undefined) publishSessionUpdated(userId, session.id);
  return { already };
};

/*
 * The ids of the sessions whose parent is `parentId`, as the table holds them now, the ones handed
 * off left out. A handed-off session keeps its parent link and its own row, but its successor owns
 * the work: it is the one the parent reaches, and a hold of the old row would only mark a session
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
 * Holds every session below `rootId` that carries no agent hold yet, on the agent's account and
 * marked with the root (see the header); the ids it held. The walk goes top-down, and a session's
 * children are read only after its own hold is written, which takes the row lock a child's insert
 * holds on its parent (heldByPausedParent): a child committed before the write is in the read, and
 * one created after it reads the flag and is born held. So one pass leaves no session without its hold, and
 * none is repeated. A session found held already is not written, its children are born held, and the
 * walk still goes below it. O(tree size) queries, O(tree size) memory.
 */
const pauseBelow = async (
  userId: number,
  rootId: string,
  setter: HoldSetter,
  stopped: boolean,
): Promise<Array<string>> => {
  const seen = new Set<string>([rootId]);
  const paused: Array<string> = [];
  const parents = [rootId];
  for (let parentId = parents.shift(); parentId !== undefined; parentId = parents.shift()) {
    for (const id of await childIdsOf(userId, parentId)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const { already } = await pauseSession(userId, id, setter, { root: rootId, stopped });
      if (!already) paused.push(id);
      parents.push(id);
    }
  }
  return paused;
};

// The holds a session created now under a held parent is born with (heldByPausedParent).
export interface InheritedHold extends StoredHold {
  // true once any hold stands; always, for what heldByPausedParent answers
  paused: true;
}

/*
 * The holds a session created now under `parentId` carries, or null when the parent carries no
 * agent hold: the parent's agent's hold under the parent's own root when a cascade holds it, else
 * the parent itself. The owner's per-session hold is not inherited: it holds that one session, so
 * the session it dispatches runs and its report waits for the lead (the owner-wide hold covers new
 * sessions through allHold.ts). The new session is written held with them (newSession.ts) and holds
 * its first message (dispatch.ts). The parent's row is read FOR UPDATE inside the transaction that
 * inserts the child, which serializes the child's creation with the parent's hold write (pauseBelow).
 */
export const heldByPausedParent = async (
  userId: number,
  parentId: string,
  transaction: Transaction,
): Promise<InheritedHold | null> => {
  const parent = await Session.findOne({
    where: { id: parentId, userId },
    attributes: ['id', ...HOLD_ATTRIBUTES],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (parent === null || !parent.agentHold) return null;
  const stored = storedHoldOf(parent);
  return {
    ...stored,
    flags: { owner: false, agent: true },
    paused: true,
    root: stored.root ?? parent.id,
  };
};

// What releasing a session did: whether it was held, what it handed over, and whether the owner's
// hold still holds it (so nothing started).
export type Resumed = Released & { wasPaused: boolean; stillHeldByOwner: boolean };

/*
 * Releases the user's session as `by` (holdRules.ts Release: 'agent', the lead's resume_agent or the
 * agent itself; 'owner', the owner's per-agent Resume), see the header: whether it was held, what it
 * handed over, and whether the owner's hold stands. A release that leaves another hold standing hands
 * nothing over.
 */
export const resumeSession = async (
  userId: number,
  sessionId: string,
  by: Extract<Release, 'agent' | 'owner'>,
): Promise<Resumed> => {
  const session = await ownedSession(userId, sessionId);
  const resumed = await inPauseOrder(session.id, async () => {
    const stored = await readHold(userId, session.id);
    // an agent's release frees only the agent's hold: a session only the owner holds was not held
    // as far as it is concerned
    const wasPaused = by === 'agent' ? stored.flags.agent : isHeld(stored.flags);
    // before any write: a session that cannot start its restored messages keeps its hold
    await ensureHeldStarter(session.id);
    await writeHold(userId, session.id, { ...stored, flags: releaseHold(stored.flags, by) });
    const released = releaseDeliveries(session.id, by);
    return { wasPaused, ...released, stillHeldByOwner: heldByOwner(session.id) };
  });
  publishSessionUpdated(userId, session.id);
  return resumed;
};

/*
 * Releases the agent hold of a session below a resumed root, only while the root still holds it: the
 * release is one conditional write, `pausedBy` equal to the root, inside the session's own order, and
 * its held messages are handed over only when that write changed the row. A hold of the session's own
 * that lands after the resume read its list sets `pausedBy` to null (pauseSession), so the write finds
 * no row, and the session stays held with its messages waiting. The owner's hold on it, if any, is
 * left standing. Null then; otherwise what it held.
 */
const resumeHeldBy = async (
  userId: number,
  sessionId: string,
  rootId: string,
): Promise<Released | null> => {
  const resumed = await inPauseOrder(sessionId, async () => {
    await ensureHeldStarter(sessionId);
    const [, changed] = await sequelize.query(
      `UPDATE "sessions"
         SET "agentHold" = false, "pausedBy" = NULL, "pausedByAgentId" = NULL,
             "paused" = "ownerHold", "holdStopped" = ("ownerHold" AND "holdStopped")
       WHERE "id" = :sessionId AND "userId" = :userId AND "pausedBy" = :rootId AND "agentHold"`,
      { replacements: { sessionId, userId, rootId }, type: QueryTypes.UPDATE },
    );
    return changed === 0 ? null : releaseDeliveries(sessionId, 'agent');
  });
  if (resumed !== null) publishSessionUpdated(userId, sessionId);
  return resumed;
};

// Mirrors every stored hold before the hub answers anything (main.ts; the owner-wide one is
// pauseAll.ts restoreAllPauses); how many it found. A retired session holds nothing (migration 126).
export const restorePauses = async (): Promise<number> => {
  const paused = await Session.findAll({
    where: { paused: true, retired: false },
    attributes: ['id', 'userId', 'ownerHold', 'agentHold'],
  });
  for (const session of paused) {
    if (session.userId === null) continue;
    if (session.ownerHold) holdDeliveries(session.id, session.userId, 'owner');
    if (session.agentHold || !session.ownerHold) {
      holdDeliveries(session.id, session.userId, 'agent');
    }
  }
  return paused.length;
};

/*
 * Releases the holds `by` clears (holdRules.ts: 'killByOwner' both, 'killByAgent' the agent's) and
 * drops what the session held instead of handing it over (turns.ts dropHeld): Kill's side of a hold,
 * and what retiring a session does (clearHoldsOfRetired). How many held messages were dropped. The
 * stored flags and the mirror are changed together, in the session's order.
 */
export const dropHoldOf = async (
  userId: number,
  sessionId: string,
  by: Extract<Release, 'killByOwner' | 'killByAgent'>,
): Promise<number> => {
  const dropped = await inPauseOrder(sessionId, async () => {
    const stored = await readHold(userId, sessionId);
    if (isHeld(stored.flags)) {
      await writeHold(userId, sessionId, { ...stored, flags: releaseHold(stored.flags, by) });
    }
    return { changed: isHeld(stored.flags), dropped: dropHeld(sessionId, by) };
  });
  if (dropped.changed) publishSessionUpdated(userId, sessionId);
  return dropped.dropped;
};

// A session is retired (the owner set it aside): every hold on it ends and what it held is dropped,
// not handed over, since a retired session is not worked with and a release would start a run for it
// (migration 126).
export const clearHoldsOfRetired = async (userId: number, sessionId: string): Promise<void> => {
  await dropHoldOf(userId, sessionId, 'killByOwner');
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
 * Releases each session the root held, one at a time, in the order given. A session whose held
 * messages would start a run takes its place under the user's width limit and its seat's cap first,
 * as the target's resume does (reservePlaces), and gives it back once resumed, since the run is then
 * counted as running; one that finds no place is left held by the root, so a second resume of the
 * root tries it again. A session that is no longer held by the root when its turn comes (a hold of
 * its own landed meanwhile) is left held and not listed (resumeHeldBy). Anything else a resume does
 * not touch.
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
    if (waiting > 0 && runningTurn(id) === undefined && !heldByOwner(id)) {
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
          heldByOwner: heldByOwner(id),
        });
      }
    } finally {
      release();
    }
  }
  return resumed;
};

// A hold by the calling agent on the target and every session below it (stop, pause).
const agentSetter = (caller: Pick<HubContext, 'agentId'>): HoldSetter => ({
  by: 'agent',
  agentId: caller.agentId,
});

// pause_agent, stop_agent and resume_agent, bound to the calling session like the rest of its hub ops.
export const pauseOps = (
  caller: Pick<HubContext, 'userId' | 'sessionId' | 'agentId'>,
): Pick<HubOps, 'pause' | 'stop' | 'resume'> => {
  /*
   * Holds the target and every session below it on the caller's account; the target's own state, and
   * the sessions below it that this call held. Pause lets each running step end after its running
   * tool call (holdInterrupt.ts pauseAtToolBoundary); Stop interrupts them now, taking their reports
   * as the call's own (kill.ts swallowReports), so a stopped session's result reaches nobody but the
   * hold.
   */
  const hold = async (sessionId: string, verb: 'pause' | 'stop'): ReturnType<HubOps['pause']> => {
    if ((await controllable(caller, sessionId)) === null) throw notFound();
    const id = sessionId.toLowerCase();
    const setter = agentSetter(caller);
    const stopped = verb === 'stop';
    const { already } = await pauseSession(caller.userId, id, setter, { stopped });
    const belowIds = await pauseBelow(caller.userId, id, setter, stopped);
    const running = [id, ...belowIds].filter((target) => runningTurn(target) !== undefined);
    if (stopped) {
      const swallowing = swallowReports(running);
      await Promise.all(
        running.map(async (target) => interruptAndHold(target, 'stop', 'agent')),
      ).finally(() => {
        swallowing.release();
      });
    } else {
      for (const target of running) pauseAtToolBoundary(target, caller.userId, 'agent');
    }
    const below = belowIds.map((belowId): PausedBelow => ({
      sessionId: belowId,
      pause: pauseStateOf(belowId),
    }));
    return { sessionId: id, pause: pauseStateOf(id), already, below };
  };
  return {
    pause: async (sessionId) => hold(sessionId, 'pause'),
    stop: async (sessionId) => hold(sessionId, 'stop'),
    resume: async (sessionId) => {
      const seat = await controllable(caller, sessionId);
      if (seat === null) throw notFound();
      const id = sessionId.toLowerCase();
      const starts = heldCount(id) > 0 && runningTurn(id) === undefined && !heldByOwner(id);
      const release = starts
        ? await reservePlaces(caller.userId, seat, (await hubSettings()).maxRunningSessions)
        : (): void => undefined;
      // the place is given back before the sessions below take theirs: the run it started is then
      // counted as running
      const own = await resumeSession(caller.userId, id, 'agent').finally(release);
      // read after the target is resumed: a session created under it from here on is not held, and
      // one created held before is in the list, so none is left held by a root that is resumed
      const held = await Session.findAll({
        where: { userId: caller.userId, paused: true, pausedBy: id },
        attributes: ['id', 'agentId'],
      });
      const below = await resumeHeld(caller.userId, id, held);
      const heldByOwnerNow = own.stillHeldByOwner;
      return own.wasPaused
        ? {
            sessionId: id,
            state: 'resumed',
            held: own.count,
            started: own.started,
            heldByOwner: heldByOwnerNow,
            below,
          }
        : { sessionId: id, state: 'notPaused', heldByOwner: heldByOwnerNow, below };
    },
  };
};
