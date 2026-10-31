import Session from '../../database/models/Session';
import { HubToolError } from '../claude/tools/contract';
import type { HubOps } from '../claude/tools/contract';
import { hubSettings } from '../settings/hubSettings';
import { reachable, reservePlaces } from './hubOps';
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

const writePaused = async (userId: number, sessionId: string, paused: boolean): Promise<void> => {
  await Session.update({ paused }, { where: { id: sessionId, userId }, silent: true });
};

// Pauses the user's session (see the header); whether it was paused already.
export const pauseSession = async (
  userId: number,
  sessionId: string,
): Promise<{ already: boolean }> => {
  const session = await ownedSession(userId, sessionId);
  const already = await inPauseOrder(session.id, async () => {
    const was = isPaused(session.id);
    await writePaused(userId, session.id, true);
    holdDeliveries(session.id);
    return was;
  });
  publishSessionUpdated(userId, session.id);
  return { already };
};

// Resumes the user's session (see the header): whether it was paused, and what it held.
export const resumeSession = async (
  userId: number,
  sessionId: string,
): Promise<Released & { wasPaused: boolean }> => {
  const session = await ownedSession(userId, sessionId);
  const resumed = await inPauseOrder(session.id, async () => {
    const wasPaused = isPaused(session.id);
    await writePaused(userId, session.id, false);
    return { wasPaused, ...releaseDeliveries(session.id) };
  });
  publishSessionUpdated(userId, session.id);
  return resumed;
};

// Mirrors every stored pause before the hub answers anything (main.ts); how many it found.
export const restorePauses = async (): Promise<number> => {
  const paused = await Session.findAll({ where: { paused: true }, attributes: ['id'] });
  for (const session of paused) holdDeliveries(session.id);
  return paused.length;
};

const notFound = (): HubToolError => new HubToolError('No such session');

// pause_agent and resume_agent, bound to the calling session like the rest of its hub ops.
export const pauseOps = (
  caller: Pick<HubContext, 'userId' | 'sessionId' | 'agentId'>,
): Pick<HubOps, 'pause' | 'resume'> => ({
  pause: async (sessionId) => {
    if ((await reachable(caller, sessionId)) === null) throw notFound();
    const id = sessionId.toLowerCase();
    const { already } = await pauseSession(caller.userId, id);
    return { sessionId: id, pause: runningTurn(id) === undefined ? 'paused' : 'pausing', already };
  },
  resume: async (sessionId) => {
    const seat = await reachable(caller, sessionId);
    if (seat === null) throw notFound();
    const id = sessionId.toLowerCase();
    const starts = heldCount(id) > 0 && runningTurn(id) === undefined;
    const release = starts
      ? await reservePlaces(caller.userId, seat, (await hubSettings()).maxRunningSessions)
      : (): void => undefined;
    try {
      const { wasPaused, count, started } = await resumeSession(caller.userId, id);
      return wasPaused
        ? { sessionId: id, state: 'resumed', held: count, started }
        : { sessionId: id, state: 'notPaused' };
    } finally {
      release();
    }
  },
});
