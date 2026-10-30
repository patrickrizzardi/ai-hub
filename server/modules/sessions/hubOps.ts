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
import { hubSettings } from '../settings/hubSettings';
import { wakeUpMessage } from './hubMessage';
import { awaitReport, lastActivity, reportTo } from './reports';
import { markWaiting } from './runState';
import { busyFor, isBusy, runningCount, runningTurn } from './turns';

/*
 * The hub operations behind the hub tools (claude/tools/), bound to the session whose agent calls
 * them. Everything is scoped to the caller's user, and a session the caller may not address
 * answers "No such session", the same as one that does not exist or is someone else's.
 *
 * Who may address whom is decided in one place, mayAddress: today a dispatcher reaches the sessions
 * it dispatched and the ones they dispatched, its subtree. The org chart, which is to define who
 * may talk to whom, replaces that function's body and nothing else.
 *
 * Apart from that rule, a send or a wait aimed at the caller's own session or at any session above
 * it is refused with its own reason: those sessions are waiting on the caller, so each would wait
 * for the other until the tool timeout.
 *
 * The width limit (the maxRunningSessions setting, modules/settings/) counts the user's running
 * sessions plus the dispatches in flight that will start one, so two dispatches at once cannot
 * both take the last place. A message into a session that is already running starts nothing and is
 * not counted. There is no depth limit and no limit per dispatcher: the tool itself is the opt-in.
 * The limit is read at each dispatch; a wait or a stop blocks for the run's own limits (`limits`),
 * the ones its tools were built with, so it always answers before the CLI's cap on the call.
 */

type Emit = (event: SessionEvent) => void;

// What the ops need from dispatch.ts, handed in so this file does not import it.
export interface HubContext extends HubCaller {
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

/*
 * Whether the caller may send to, wait on, look at or stop the target: true when the target is the
 * caller's user's and the caller is above it (UNION, not UNION ALL, so a cycle someone wrote into the
 * table by hand ends the walk instead of looping).
 */
export const mayAddress = async (caller: HubCaller, targetId: string): Promise<boolean> => {
  if (!UUID.test(targetId)) return false;
  const rows = await sequelize.query<{ id: string }>(
    `WITH RECURSIVE "up" AS (
       SELECT "id", "parentSessionId" FROM "sessions" WHERE "id" = :targetId AND "userId" = :userId
       UNION
       SELECT "s"."id", "s"."parentSessionId" FROM "sessions" AS "s"
       JOIN "up" ON "s"."id" = "up"."parentSessionId" AND "s"."userId" = :userId
     )
     SELECT "id" FROM "up" WHERE "id" = :callerId AND "id" <> :targetId LIMIT 1`,
    {
      replacements: { userId: caller.userId, targetId, callerId: caller.sessionId },
      type: QueryTypes.SELECT,
    },
  );
  return rows.length > 0;
};

const deadlock = (): HubToolError =>
  new HubToolError(
    'that is your own session or one above you; it is waiting on you, so you would wait on each other',
  );

// Refuses an id the caller may not address; the id as stored (lowercase) when it may.
const addressable = async (caller: HubCaller, id: string, above: Set<string>): Promise<string> => {
  const canonical = id.toLowerCase();
  if (above.has(canonical)) throw deadlock();
  if (!(await mayAddress(caller, canonical))) throw notFound();
  return canonical;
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

const createDispatch =
  (ctx: HubContext): HubOps['dispatch'] =>
  async (request: DispatchRequest) => {
    const caller: HubCaller = { userId: ctx.userId, sessionId: ctx.sessionId };
    const input =
      'sessionId' in request
        ? {
            userId: ctx.userId,
            sessionId: await addressable(caller, request.sessionId, await lineage(caller)),
            interrupt: request.interrupt,
            skipRelevance: false,
          }
        : {
            userId: ctx.userId,
            agentId: request.agentId,
            projectId: request.projectId,
            parentSessionId: ctx.sessionId,
          };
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
    const release =
      'sessionId' in input && runningTurn(input.sessionId) !== undefined
        ? (): void => undefined
        : reserveRun(ctx.userId, maxRunningSessions);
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
  (caller: HubCaller, { waitMs }: HubToolLimits): HubOps['wait'] =>
  async (sessionIds, until, signal) => {
    const above = await lineage(caller);
    const ids: Array<string> = [];
    for (const id of sessionIds) {
      const canonical = await addressable(caller, id, above);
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
  (caller: HubCaller): HubOps['status'] =>
  async (sessionIds) => {
    if (sessionIds === undefined) {
      const children = await Session.findAll({
        where: { userId: caller.userId, parentSessionId: caller.sessionId },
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
  (caller: HubCaller, { waitMs }: HubToolLimits): HubOps['stop'] =>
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
  const caller: HubCaller = { userId: ctx.userId, sessionId: ctx.sessionId };
  return {
    dispatch: createDispatch(ctx),
    wait: createWait(caller, ctx.limits),
    status: createStatus(caller),
    stop: createStop(caller, ctx.limits),
  };
};
