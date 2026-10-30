import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { HubToolError } from '../claude/tools/contract';
import type {
  AgentReport,
  DispatchRequest,
  HubCaller,
  HubOps,
  StatusEntry,
  StopOutcome,
  WaitEntry,
} from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { LibraryError } from '../library/errors';
import { addressableTarget, delegateReach } from '../org/reach';
import type { DelegateReach, DelegateTarget } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { wakeUpMessage } from './hubMessage';
import { awaitReport, lastActivity, reportTo } from './reports';
import { markWaiting } from './runState';
import { busyFor, isBusy, runningCount, runningSessionIds, runningTurn } from './turns';

/*
 * The hub operations behind the hub tools (claude/tools/), bound to the session whose agent calls
 * them. Everything is scoped to the caller's user, and a session the caller may not address
 * answers "No such session", the same as one that does not exist or is someone else's.
 *
 * Who may reach whom is the org chart's (shared/validation/Org.ts, modules/org/reach.ts), read on
 * every call. A new agent may be dispatched only when the caller's seat has a delegate line to that
 * agent's seat; a refusal names the agents the caller may dispatch, so the model can pick again. An
 * existing session may be addressed (sent to, waited on, looked at, stopped) only when the caller's
 * own session dispatched it and the caller's seat still has a delegate line to its definition:
 * mayAddress. Reach is direct, so a grandchild is its own dispatcher's to address, not the
 * caller's; a session the user started, a sibling's and another user's are never reachable. An
 * agent whose definition has no seat reaches nothing. Removing a line cuts the dispatcher off from
 * the sessions it dispatched along it; their results still reach it when they finish.
 *
 * Apart from that rule, a send or a wait aimed at the caller's own session or at any session above
 * it is refused with its own reason: those sessions are waiting on the caller, so each would wait
 * for the other until the tool timeout.
 *
 * The width limit (the maxRunningSessions setting, modules/settings/) counts the user's running
 * sessions plus the dispatches in flight that will start one, so two dispatches at once cannot
 * both take the last place. A message into a session that is already running starts nothing and is
 * not counted. There is no depth limit and no limit per dispatcher: the tool itself is the opt-in.
 * A seat's own cap (maxRunning) counts the user's running sessions of the seat's definition, those
 * the user started included, plus the dispatches of it in flight; it is checked under a lock per
 * seat, so two dispatches of one seat cannot both take its last place either.
 * The limits are read at each dispatch; a wait or a stop blocks for the run's own limits (`limits`),
 * the ones its tools were built with, so it always answers before the CLI's cap on the call.
 */

type Emit = (event: SessionEvent) => void;

// What the ops need from dispatch.ts, handed in so this file does not import it.
export interface HubContext extends HubCaller {
  // the caller's agent definition, whose seat decides what it reaches; fixed for the run
  agentId: number;
  // where events of a session the caller dispatches go: the caller's own subscribers
  attach: (sessionId: string) => Emit;
  // the run's hub tool limits, the same the tools were built with (claude/tools/settings.ts)
  limits: HubToolLimits;
  // dispatch.ts's dispatch, bound to the caller's runner and picker
  dispatch: (
    input:
      | { userId: number; agentId: number; projectId: number; parentSessionId: string }
      | { userId: number; sessionId: string; interrupt: boolean; skipRelevance: boolean },
    text: string,
    attach: (sessionId: string) => Emit,
  ) => Promise<string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notFound = (): HubToolError => new HubToolError('No such session');

// The caller as the org checks see it.
type OrgCaller = HubCaller & { agentId: number };

// The caller's own session and every session above it, by following the parent links up.
const lineage = async ({ userId, sessionId }: HubCaller): Promise<Set<string>> => {
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "up" AS (
       SELECT "id", "parentSessionId" FROM "sessions" WHERE "id" = :sessionId AND "userId" = :userId
       UNION
       SELECT "s"."id", "s"."parentSessionId" FROM "sessions" AS "s"
       JOIN "up" ON "s"."id" = "up"."parentSessionId" AND "s"."userId" = :userId
     )
     SELECT "id" FROM "up"`,
    { replacements: { userId, sessionId }, type: QueryTypes.SELECT },
  );
  return new Set(rows.map((row) => row.id));
};

// The target's seat when the caller may send to, wait on, look at or stop it (see the header);
// null otherwise.
const reachable = async (caller: OrgCaller, targetId: string): Promise<DelegateTarget | null> =>
  UUID.test(targetId) ? addressableTarget(caller, targetId.toLowerCase()) : null;

export const mayAddress = async (caller: OrgCaller, targetId: string): Promise<boolean> =>
  (await reachable(caller, targetId)) !== null;

const deadlock = (): HubToolError =>
  new HubToolError(
    'that is your own session or one above you; it is waiting on you, so you would wait on each other',
  );

// Refuses an id the caller may not address; the id as stored (lowercase) and its seat when it may.
const addressable = async (
  caller: OrgCaller,
  id: string,
  above: Set<string>,
): Promise<{ sessionId: string; seat: DelegateTarget }> => {
  const canonical = id.toLowerCase();
  if (above.has(canonical)) throw deadlock();
  const seat = await reachable(caller, canonical);
  if (seat === null) throw notFound();
  return { sessionId: canonical, seat };
};

const agentList = (targets: Array<DelegateTarget>): string =>
  targets.map(({ name, agentId }) => `${name} (agentId ${agentId})`).join(', ');

// The seat of a new agent the caller may dispatch, or a refusal naming those it may.
const dispatchable = ({ seated, targets }: DelegateReach, agentId: number): DelegateTarget => {
  const target = targets.find((candidate) => candidate.agentId === agentId);
  if (target !== undefined) return target;
  if (!seated) {
    throw new HubToolError(
      'your agent has no seat in the org chart, so there are no agents you may dispatch.',
    );
  }
  if (targets.length === 0) {
    throw new HubToolError(
      'your seat in the org chart has no delegate lines, so there are no agents you may dispatch.',
    );
  }
  throw new HubToolError(
    `agent ${agentId} is not one you may dispatch. Your seat's delegate lines reach: ${agentList(targets)}.`,
  );
};

// Dispatches that will start a run and have not yet, per user (see the header).
const starting = new Map<number, number>();

// Synchronous from the count to the increment, so two dispatches cannot both take the last place.
const reserveRun = (userId: number, maxRunningSessions: number): (() => void) => {
  const inFlight = starting.get(userId) ?? 0;
  const running = runningCount(userId) + inFlight;
  if (running >= maxRunningSessions) {
    throw new HubToolError(
      `${running} of your agents are already running, the most allowed at once (${maxRunningSessions}). Wait for some to finish, then dispatch the rest.`,
    );
  }
  starting.set(userId, inFlight + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (starting.get(userId) ?? 1) - 1;
    if (left === 0) starting.delete(userId);
    else starting.set(userId, left);
  };
};

// Dispatches of a seat's definition that will start a run and have not yet, by user and agent.
const seatStarting = new Map<string, number>();
// The tail of each seat's reservations, so one runs at a time (see reserveSeat).
const seatLocks = new Map<string, Promise<void>>();

const withSeatLock = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
  const result = (seatLocks.get(key) ?? Promise.resolve()).then(work);
  const settled = (): void => undefined;
  const tail: Promise<void> = result.then(settled, settled).then(() => {
    if (seatLocks.get(key) === tail) seatLocks.delete(key);
  });
  seatLocks.set(key, tail);
  return result;
};

/*
 * Takes a place under the seat's cap, or refuses when it is full. The running sessions and the
 * dispatches in flight are read together, before the one await, so a dispatch that moves from in
 * flight to running meanwhile is counted once; the lock keeps the next reservation of the seat
 * from reading until this one has counted itself in.
 */
const reserveSeat = async (userId: number, seat: DelegateTarget): Promise<() => void> => {
  const { maxRunning } = seat;
  if (maxRunning === null) return (): void => undefined;
  const key = `${userId}:${seat.agentId}`;
  return withSeatLock(key, async () => {
    const ids = runningSessionIds(userId);
    const inFlight = seatStarting.get(key) ?? 0;
    const running =
      inFlight +
      (ids.length === 0
        ? 0
        : await Session.count({ where: { userId, agentId: seat.agentId, id: ids } }));
    if (running >= maxRunning) {
      throw new HubToolError(
        `${running} sessions of ${seat.name} are already running, the most its seat in the org chart allows at once (${maxRunning}). Wait for one to finish, then dispatch again.`,
      );
    }
    seatStarting.set(key, (seatStarting.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (seatStarting.get(key) ?? 1) - 1;
      if (left === 0) seatStarting.delete(key);
      else seatStarting.set(key, left);
    };
  });
};

// Resolves after ms, or when one of the signals fires, whichever is first.
const timeOrAbort = async (
  ms: number,
  ...signals: Array<AbortSignal | undefined>
): Promise<void> => {
  const signal = AbortSignal.any(signals.filter((one) => one !== undefined));
  if (signal.aborted) return;
  const ended = new AbortController();
  const timer = setTimeout(() => {
    ended.abort();
  }, ms);
  const either = AbortSignal.any([signal, ended.signal]);
  await new Promise<undefined>((resolve) => {
    either.addEventListener('abort', () => {
      resolve(undefined);
    });
  });
  clearTimeout(timer);
};

// What a dispatch request resolves to once the org allows it: what to hand dispatch.ts, and the
// seat of the definition it goes to.
const resolveRequest = async (
  caller: OrgCaller,
  request: DispatchRequest,
): Promise<{ input: Parameters<HubContext['dispatch']>[0]; seat: DelegateTarget }> => {
  if ('sessionId' in request) {
    const { sessionId, seat } = await addressable(caller, request.sessionId, await lineage(caller));
    return {
      input: {
        userId: caller.userId,
        sessionId,
        interrupt: request.interrupt,
        skipRelevance: false,
      },
      seat,
    };
  }
  return {
    input: {
      userId: caller.userId,
      agentId: request.agentId,
      projectId: request.projectId,
      parentSessionId: caller.sessionId,
    },
    seat: dispatchable(await delegateReach(caller.userId, caller.agentId), request.agentId),
  };
};

// A place under the seat's cap and the user's width limit, both or neither; the release frees both.
const reservePlaces = async (
  userId: number,
  seat: DelegateTarget,
  maxRunningSessions: number,
): Promise<() => void> => {
  const releaseSeat = await reserveSeat(userId, seat);
  try {
    const releaseRun = reserveRun(userId, maxRunningSessions);
    return () => {
      releaseRun();
      releaseSeat();
    };
  } catch (error) {
    releaseSeat();
    throw error;
  }
};

const createDispatch =
  (ctx: HubContext): HubOps['dispatch'] =>
  async (request: DispatchRequest) => {
    const { input, seat } = await resolveRequest(
      { userId: ctx.userId, sessionId: ctx.sessionId, agentId: ctx.agentId },
      request,
    );
    // the hub's report of the dispatched session's work comes back to this caller
    const wakeCaller = {
      wake: (report: AgentReport): void => {
        ctx
          .dispatch(
            {
              userId: ctx.userId,
              sessionId: ctx.sessionId,
              interrupt: false,
              skipRelevance: true,
            },
            wakeUpMessage(report),
            ctx.attach,
          )
          .catch((error: unknown) => {
            console.error(`Waking session ${ctx.sessionId} with a report failed`, error);
          });
      },
    };
    const attach = (sessionId: string): Emit => {
      reportTo(sessionId, wakeCaller);
      return ctx.attach(sessionId);
    };
    const { maxRunningSessions } = await hubSettings();
    // a message into a session that is already running starts nothing, so no cap applies to it
    const release =
      'sessionId' in input && runningTurn(input.sessionId) !== undefined
        ? (): void => undefined
        : await reservePlaces(ctx.userId, seat, maxRunningSessions);
    try {
      const sessionId = await ctx.dispatch(input, request.text, attach);
      return { sessionId };
    } catch (error) {
      if (error instanceof LibraryError) throw new HubToolError(error.message);
      throw error;
    } finally {
      release();
    }
  };

const createWait =
  (caller: OrgCaller, { waitMs }: HubToolLimits): HubOps['wait'] =>
  async (sessionIds, until, signal) => {
    const above = await lineage(caller);
    const ids: Array<string> = [];
    for (const id of sessionIds) {
      const { sessionId: canonical } = await addressable(caller, id, above);
      if (!ids.includes(canonical)) ids.push(canonical);
    }
    // from the busy check to the waiter's registration nothing awaits, so no settle slips between
    const entries = new Map<string, WaitEntry>();
    const pending = new Map<string, ReturnType<typeof awaitReport>>();
    for (const id of ids) {
      if (isBusy(id)) pending.set(id, awaitReport(id));
      else entries.set(id, { sessionId: id, state: 'idle' });
    }
    const enough = new AbortController();
    const reports = [...pending.values()].map(async (waiter) => waiter.report);
    (until === 'any' ? Promise.race(reports) : Promise.all(reports)).then(
      () => {
        enough.abort();
      },
      () => undefined,
    );
    if (pending.size > 0) {
      // the caller's run is blocked here, which its session view shows as waiting (runState.ts)
      const resume = markWaiting(caller.sessionId, 'agents');
      try {
        await timeOrAbort(waitMs, enough.signal, signal);
      } finally {
        resume();
      }
    }
    // a report already handed over is this wait's; the rest go on to their dispatcher
    for (const [id, waiter] of pending) {
      const report = waiter.taken();
      if (report === null) waiter.cancel();
      entries.set(
        id,
        report === null
          ? { sessionId: id, state: 'running', runMs: busyFor(id) ?? 0 }
          : { sessionId: id, state: 'finished', report },
      );
    }
    return ids.flatMap((id) => {
      const entry = entries.get(id);
      return entry === undefined ? [] : [entry];
    });
  };

const statusOf = (session: Session): StatusEntry => ({
  sessionId: session.id,
  title: session.title,
  running: isBusy(session.id),
  runMs: busyFor(session.id),
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  lastActivity: lastActivity(session.id) ?? session.updatedAt,
});

const createStatus =
  (caller: OrgCaller): HubOps['status'] =>
  async (sessionIds) => {
    if (sessionIds === undefined) {
      // the sessions it dispatched that it may still address (see the header)
      const { targets } = await delegateReach(caller.userId, caller.agentId);
      const children = await Session.findAll({
        where: {
          userId: caller.userId,
          parentSessionId: caller.sessionId,
          agentId: targets.map((target) => target.agentId),
        },
        order: [['createdAt', 'ASC']],
      });
      return children.map(statusOf);
    }
    const ids: Array<string> = [];
    for (const id of sessionIds) {
      const canonical = id.toLowerCase();
      if (!(await mayAddress(caller, canonical))) throw notFound();
      if (!ids.includes(canonical)) ids.push(canonical);
    }
    const rows = await Session.findAll({ where: { userId: caller.userId, id: ids } });
    return ids.flatMap((id) => {
      const row = rows.find((candidate) => candidate.id === id);
      return row === undefined ? [] : [statusOf(row)];
    });
  };

// The user's own cancel (dispatch.ts cancelTurn) with the report taken here, not sent as a hub
// message. A message still being handed over when the stop comes (its relevance pick running) is
// not stopped, exactly as for the user's cancel; its run starts after.
const createStop =
  (caller: OrgCaller, { waitMs }: HubToolLimits): HubOps['stop'] =>
  async (sessionId, signal): Promise<StopOutcome> => {
    const id = sessionId.toLowerCase();
    if (!(await mayAddress(caller, id))) throw notFound();
    const turn = runningTurn(id);
    if (turn === undefined) return { sessionId: id, state: 'notRunning' };
    const waiter = awaitReport(id);
    turn.cancel();
    const ended = new AbortController();
    const report = await Promise.race([
      waiter.report.then((taken) => {
        ended.abort();
        return taken;
      }),
      timeOrAbort(waitMs, ended.signal, signal).then(() => null),
    ]);
    const taken = report ?? waiter.taken();
    if (taken === null) {
      waiter.cancel();
      return { sessionId: id, state: 'stopping' };
    }
    return { sessionId: id, state: 'stopped', report: taken };
  };

export const createHubOps = (ctx: HubContext): HubOps => {
  const caller: OrgCaller = { userId: ctx.userId, sessionId: ctx.sessionId, agentId: ctx.agentId };
  return {
    dispatch: createDispatch(ctx),
    wait: createWait(caller, ctx.limits),
    status: createStatus(caller),
    stop: createStop(caller, ctx.limits),
  };
};
