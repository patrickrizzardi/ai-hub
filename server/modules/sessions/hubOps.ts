import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import type { FlowMessage } from '../../../shared/validation/Socket';
import { HubToolError } from '../claude/tools/contract';
import type {
  AgentReport,
  AskedQuestion,
  ConsultRequest,
  DispatchRequest,
  HubCaller,
  HubOps,
  OpsMadeElsewhere,
  StatusEntry,
  WaitEntry,
} from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { addressableTarget, consultReach, delegateReach } from '../org/reach';
import type { AddressedTarget, DelegateReach, DelegateTarget } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { refuseHandedOff } from './handedOff';
import { briefedSend, briefedStart } from './backBrief';
import { consultProject } from './consultProject';
import { cardSentFor, understandingOp } from './hubBoard';
import { consultMessage, questionMessage, wakeUpMessage } from './hubMessage';
import { awaitTakeBack, setInbox } from './inbox';
import type { TakeBackWaiter } from './inbox';
import {
  answerQuestion,
  markDelivered,
  markSent,
  openQuestion,
  questionsFor,
  untilAsked,
  withdrawQuestion,
} from './questions';
import type { Question } from './questions';
import { awaitReport, lastActivity, messageFlow, reportTo } from './reports';
import type { ReportWaiter } from './reports';
import type { Replaced } from './replacementHandoff';
import { pauseOf } from './runState';
import { markSessionWaiting, publishSessionUpdated } from './sessions';
import { busyFor, isBusy, runningCount, runningSessionIds, runningTurn, sendInto } from './turns';

/*
 * The hub operations behind the hub tools (claude/tools/), bound to the session whose agent calls
 * them. Everything is scoped to the caller's user, and a session the caller may not address
 * answers "No such session", the same as one that does not exist or is someone else's.
 *
 * Who may reach whom is the org chart's (shared/validation/Org.ts, modules/org/reach.ts), read on
 * every call. A new agent may be dispatched only when the caller's seat has a delegate line to that
 * agent's seat; a refusal names the agents the caller may dispatch, so the model can pick again. An
 * existing session may be addressed (sent to, waited on, looked at, stopped, paused and resumed,
 * pause.ts) only when the caller's own session dispatched it and the caller's seat still has a
 * delegate line to its definition: mayAddress. Reach is direct, so a grandchild is its own
 * dispatcher's to address, not the caller's, with one exception: a stop aimed at a session also
 * stops every session below it, at any depth (stop.ts). A session the user started, a sibling's and another
 * user's are never reachable. An agent whose definition has no seat reaches nothing. Removing a
 * line cuts the dispatcher off from the sessions it dispatched along it; their results still reach
 * it when they finish.
 *
 * A delegate line whose back brief switch is on starts the agent in brief mode, and a send to it
 * is an approval or an addendum (backBrief.ts).
 *
 * consult works the same way along consult lines, drawn in either direction: a new consultant may be
 * asked only of a definition the caller's seat has a consult line with, and runs as a read-only
 * child of the caller (mode consult, dispatch.ts) in the caller's project, or in a scratch folder
 * when it has none or the consultant is not attached to it (consultProject.ts). The consultant is
 * addressed like a session the caller dispatched (sent to, waited on, looked at, stopped) while that
 * consult line stands, its answer comes back the same way, and it counts toward both limits below.
 *
 * Apart from that rule, a send or a wait aimed at the caller's own session or at any session above
 * it is refused with its own reason: those sessions are waiting on the caller, so each would wait
 * for the other until the tool timeout.
 *
 * Questions go the other way along a delegate line, and only one step: ask is allowed only when the
 * caller was dispatched by an agent whose seat still has a delegate line to the caller's definition
 * (the same check as that agent's own mayAddress of the caller), and asks that session. It blocks
 * until the answer or the run's wait cap. The question reaches the dispatcher in its wait (a wait
 * returns early with every question open for its caller, and at once when one is open as it
 * starts), or else as a hub message: into its running run, or starting a run when it is idle, the
 * way a wake-up does. Only the session asked may answer (sessions/questions.ts).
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
  // dispatch.ts's dispatch with the caller's runner and picker; sent by fromSessionId, null the hub
  dispatch: (
    input:
      | {
          userId: number;
          agentId: number;
          projectId: number | null;
          parentSessionId: string;
          mode: SessionMode;
          // the session's title, when it is not to be made from the first message
          title?: string;
          // the git worktree the new session starts in (dispatch.ts ChildWorktree)
          worktree?: { branch: string; base?: string | undefined };
          // the session whose worktree the new one takes over (worktreeHandoff.ts)
          replaces?: Replaced;
          // the card the session is sent for (sessions.sentForTaskId), checked against the caller's sight
          sentForTaskId?: number;
        }
      | {
          userId: number;
          sessionId: string;
          interrupt: boolean;
          skipRelevance: boolean;
          // the mode the session switches to before this message; absent is no change
          mode?: SessionMode;
        },
    text: string,
    attach: (sessionId: string) => Emit,
    fromSessionId: string | null,
  ) => Promise<string>;
  // dispatch.ts's sendHubMessage for the caller's user, which reaches a session idle since a restart
  hubMessage: (sessionId: string, text: string, fromSessionId: string | null) => Promise<void>;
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

// The target's seat and mode when the caller may address it (see the header); null otherwise.
export const reachable = async (caller: OrgCaller, id: string): Promise<AddressedTarget | null> =>
  UUID.test(id) ? addressableTarget(caller, id.toLowerCase()) : null;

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
): Promise<{ sessionId: string; seat: AddressedTarget }> => {
  const canonical = id.toLowerCase();
  if (above.has(canonical)) throw deadlock();
  const seat = await reachable(caller, canonical);
  if (seat === null) throw notFound();
  await refuseHandedOff(canonical);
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

// The seat of a new consultant the caller may ask, or a refusal naming those it may.
const consultable = ({ seated, targets }: DelegateReach, agentId: number): DelegateTarget => {
  const target = targets.find((candidate) => candidate.agentId === agentId);
  if (target !== undefined) return target;
  if (!seated) {
    throw new HubToolError(
      'your agent has no seat in the org chart, so there are no agents you may consult.',
    );
  }
  if (targets.length === 0) {
    throw new HubToolError(
      'your seat in the org chart has no consult lines, so there are no agents you may consult.',
    );
  }
  throw new HubToolError(
    `agent ${agentId} is not one you may consult. Your seat's consult lines reach: ${agentList(targets)}.`,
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
export const timeOrAbort = async (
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

// What a request resolves to once the org allows it: what to hand dispatch.ts, the text the
// session is sent, the seat of the definition it goes to, and the kind of line it travels.
interface Resolved {
  input: Parameters<HubContext['dispatch']>[0];
  text: string;
  seat: DelegateTarget;
  line: FlowMessage['line'];
}

const resolveRequest = async (caller: OrgCaller, request: DispatchRequest): Promise<Resolved> => {
  if ('sessionId' in request) {
    const { sessionId, seat } = await addressable(caller, request.sessionId, await lineage(caller));
    const { text, mode } = briefedSend(sessionId, seat.mode, request);
    return {
      input: {
        userId: caller.userId,
        sessionId,
        interrupt: request.interrupt,
        skipRelevance: false,
        ...(mode === undefined ? {} : { mode }),
      },
      text,
      seat,
      line: seat.mode === 'consult' ? 'consult' : 'delegate',
    };
  }
  const seat = dispatchable(await delegateReach(caller.userId, caller.agentId), request.agentId);
  // only a session the caller dispatched (and may still address) can hand its worktree over
  const { replacesSessionId, handoff } = request;
  // the tool refuses either without the other; this guards a caller that skips the tool
  if ((replacesSessionId === undefined) !== (handoff === undefined)) {
    throw new HubToolError('A handoff goes with replacesSessionId, and a replacement needs one.');
  }
  const replaced =
    replacesSessionId === undefined || handoff === undefined
      ? null
      : {
          sessionId: (await addressable(caller, replacesSessionId, await lineage(caller)))
            .sessionId,
          handoff,
        };
  const sentFor = request.taskId === undefined ? null : await cardSentFor(caller, request.taskId);
  const { text, mode, title } = briefedStart(seat.backBrief, request.text);
  return {
    input: {
      userId: caller.userId,
      agentId: request.agentId,
      projectId: request.projectId,
      parentSessionId: caller.sessionId,
      mode,
      ...(title === undefined ? {} : { title }),
      ...(request.worktree === undefined ? {} : { worktree: request.worktree }),
      ...(replaced === null ? {} : { replaces: replaced }),
      ...(sentFor === null ? {} : { sentForTaskId: sentFor }),
    },
    text,
    seat,
    line: 'delegate',
  };
};

/*
 * A follow-up goes to a consultant the caller asked (any other session answers "No such session").
 * A new one runs in the caller's project if attached to it, else in a scratch folder.
 */
const resolveConsult = async (caller: OrgCaller, request: ConsultRequest): Promise<Resolved> => {
  if ('sessionId' in request) {
    const { sessionId, seat } = await addressable(caller, request.sessionId, await lineage(caller));
    if (seat.mode !== 'consult') throw notFound();
    return {
      input: { userId: caller.userId, sessionId, interrupt: false, skipRelevance: false },
      text: request.text,
      seat,
      line: 'consult',
    };
  }
  const seat = consultable(await consultReach(caller.userId, caller.agentId), request.agentId);
  const [projectId, asker] = await Promise.all([
    consultProject(caller, request.agentId),
    findAgent(caller.userId, caller.agentId),
  ]);
  return {
    input: {
      userId: caller.userId,
      agentId: request.agentId,
      projectId,
      parentSessionId: caller.sessionId,
      mode: 'consult',
      // its first message opens with the hub's block, so the title is made from the question
      title: `${seat.name}: ${request.text}`,
    },
    text: consultMessage(
      { name: asker.name, sessionId: caller.sessionId, hasProject: projectId !== null },
      request.text,
    ),
    seat,
    line: 'consult',
  };
};

// A place under the seat's cap and the user's width limit, both or neither; the release frees both.
export const reservePlaces = async (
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

// A hub message into the caller's own session, sent by another session: the report of one it
// dispatched (a wake-up), or a question one asks it; with no sender, the hub's own (a hand-over).
const toCaller = async (ctx: HubContext, text: string, from: string | null): Promise<string> =>
  ctx.dispatch(
    { userId: ctx.userId, sessionId: ctx.sessionId, interrupt: false, skipRelevance: true },
    text,
    ctx.attach,
    from,
  );

// Hands a resolved request to dispatch.ts under both limits, the session's report bound to the caller.
const sendResolved = async (
  ctx: HubContext,
  { input, text, seat, line }: Resolved,
): Promise<{ sessionId: string }> => {
  // the hub's report of the dispatched session's work comes back to this caller
  const wakeCaller = {
    to: ctx.sessionId,
    wake: (report: AgentReport): void => {
      toCaller(ctx, wakeUpMessage(report), report.sessionId).catch((error: unknown) => {
        console.error(`Waking session ${ctx.sessionId} with a report failed`, error);
      });
    },
  };
  // This attach travels down into the dispatched session's hub tools, so what that one dispatches
  // is attached through it too. Only its own session reports here; a grandchild's goes elsewhere.
  let bound: string | null = null;
  const attach = (sessionId: string): Emit => {
    bound ??= sessionId;
    if (bound === sessionId) reportTo(sessionId, wakeCaller);
    return ctx.attach(sessionId);
  };
  const { maxRunningSessions } = await hubSettings();
  // a message into a session that is already running starts nothing, so no cap applies to it
  const release =
    'sessionId' in input && runningTurn(input.sessionId) !== undefined
      ? (): void => undefined
      : await reservePlaces(ctx.userId, seat, maxRunningSessions);
  try {
    const sessionId = await ctx.dispatch(input, text, attach, ctx.sessionId);
    messageFlow(ctx.userId, ctx.sessionId, sessionId, line);
    return { sessionId };
  } catch (error) {
    if (error instanceof LibraryError) throw new HubToolError(error.message);
    throw error;
  } finally {
    release();
  }
};

const createDispatch =
  (ctx: HubContext, caller: OrgCaller): HubOps['dispatch'] =>
  async (request) =>
    sendResolved(ctx, await resolveRequest(caller, request));

const createConsult =
  (ctx: HubContext, caller: OrgCaller): HubOps['consult'] =>
  async (request) =>
    sendResolved(ctx, await resolveConsult(caller, request));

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
    // each with the owner taking it back (handover.ts), which ends the wait on it as a report would
    const pending = new Map<string, { waiter: ReportWaiter; back: TakeBackWaiter }>();
    for (const id of ids) {
      if (isBusy(id)) {
        const waiter = awaitReport(id);
        pending.set(id, { waiter, back: awaitTakeBack(id, () => waiter.taken() !== null) });
      } else entries.set(id, { sessionId: id, state: 'idle' });
    }
    const enough = new AbortController();
    const reports = [...pending.values()].map(async ({ waiter, back }) =>
      Promise.race([waiter.report, back.report]),
    );
    (until === 'any' ? Promise.race(reports) : Promise.all(reports)).then(
      () => {
        enough.abort();
      },
      () => undefined,
    );
    // a question to the caller ends the wait at once, whether open already or asked meanwhile
    const listening = untilAsked(caller.sessionId);
    listening.asked.then(
      () => {
        enough.abort();
      },
      () => undefined,
    );
    if (pending.size > 0) {
      // the caller's run is blocked here, which its session view shows as waiting (runState.ts)
      const resume = markSessionWaiting(caller.userId, caller.sessionId, 'agents');
      try {
        await timeOrAbort(waitMs, enough.signal, signal);
      } finally {
        resume();
      }
    }
    // from here to the return nothing awaits, so a question asked after stop() is not heard by this
    // wait and goes out as a hub message instead (createAsk)
    listening.stop();
    const asked = questionsFor(caller.sessionId);
    for (const question of asked) markDelivered(question.id);
    // a report or take-back already handed over is this wait's; the rest go on to their dispatcher
    for (const [id, { waiter, back }] of pending) {
      back.stop();
      const report = waiter.taken() ?? back.taken();
      if (waiter.taken() === null) waiter.cancel();
      entries.set(
        id,
        report === null
          ? { sessionId: id, state: 'running', runMs: busyFor(id) ?? 0 }
          : { sessionId: id, state: 'finished', report },
      );
    }
    return [
      ...asked.map((question): WaitEntry => ({ state: 'question', ...askedOf(question) })),
      ...ids.flatMap((id) => {
        const entry = entries.get(id);
        return entry === undefined ? [] : [entry];
      }),
    ];
  };

const statusOf = (session: Session): StatusEntry => ({
  sessionId: session.id,
  title: session.title,
  running: isBusy(session.id),
  runMs: busyFor(session.id),
  contextTokens: session.contextTokens,
  contextWindow: session.contextWindow,
  lastActivity: lastActivity(session.id) ?? session.updatedAt,
  backBrief: session.mode === 'brief',
  pause: pauseOf(session.paused, runningTurn(session.id) !== undefined),
});

const createStatus =
  (caller: OrgCaller): HubOps['status'] =>
  async (sessionIds) => {
    if (sessionIds === undefined) {
      // the sessions it dispatched or asked that it may still address (see the header)
      const [delegates, consultants] = await Promise.all([
        delegateReach(caller.userId, caller.agentId),
        consultReach(caller.userId, caller.agentId),
      ]);
      const agentIds = ({ targets }: DelegateReach): Array<number> =>
        targets.map((target) => target.agentId);
      const children = await Session.findAll({
        where: {
          userId: caller.userId,
          parentSessionId: caller.sessionId,
          [Op.or]: [
            { mode: ['work', 'brief'], agentId: agentIds(delegates) },
            { mode: 'consult', agentId: agentIds(consultants) },
          ],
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

const askedOf = ({ id, askerId, askerName, text }: Question): AskedQuestion => ({
  questionId: id,
  sessionId: askerId,
  agentName: askerName,
  text,
});

/*
 * Puts a question nobody's wait took in front of the session asked: into its running run, marked
 * delivered when the SDK reports the message delivered; else as the first message of a new run,
 * which has nothing queued ahead of it and is delivered as the run starts. A paused session holds
 * it instead (turns.ts), and starts no run.
 */
const sendQuestion = async (ctx: HubContext, question: Question): Promise<void> => {
  const text = questionMessage(askedOf(question));
  const sendId = sendInto(question.answererId, text, question.askerId);
  if (sendId !== null) {
    markSent(question.id, sendId);
    return;
  }
  const opensRun = !isBusy(question.answererId);
  await ctx.hubMessage(question.answererId, text, question.askerId);
  if (opensRun && runningTurn(question.answererId) !== undefined) markDelivered(question.id);
};

// The session that dispatched the caller, when its seat still has a delegate line to the caller.
const askable = async (caller: OrgCaller): Promise<string> => {
  const own = await Session.findOne({ where: { id: caller.sessionId, userId: caller.userId } });
  const parentId = own?.parentSessionId ?? null;
  if (parentId === null) {
    throw new HubToolError(
      'no agent dispatched you, so there is nobody above you to ask. Decide for yourself, and say in your closing reply what you decided and why.',
    );
  }
  const parent = await Session.findOne({ where: { id: parentId, userId: caller.userId } });
  const lineStands =
    parent?.agentId !== null &&
    parent?.agentId !== undefined &&
    (await mayAddress(
      { userId: caller.userId, sessionId: parentId, agentId: parent.agentId },
      caller.sessionId,
    ));
  if (!lineStands) {
    throw new HubToolError(
      'the agent that dispatched you no longer has a delegate line to you in the org chart, so you cannot ask it. Decide for yourself, and say in your closing reply what you decided and why.',
    );
  }
  return parentId;
};

const createAsk =
  (ctx: HubContext, caller: OrgCaller): HubOps['ask'] =>
  async (text, signal) => {
    const answererId = await askable(caller);
    const asker = await findAgent(caller.userId, caller.agentId);
    const opened = openQuestion({
      askerId: caller.sessionId,
      askerName: asker.name,
      answererId,
      text,
    });
    if (opened === null) {
      throw new HubToolError('you already have a question open; wait for its answer first.');
    }
    const { question, heard } = opened;
    messageFlow(caller.userId, caller.sessionId, answererId, 'delegate');
    const started = Date.now();
    // the caller's run is blocked here, which its session view shows as waiting (runState.ts)
    // for an ask this is also the push of the question just opened
    const resume = markSessionWaiting(caller.userId, caller.sessionId, 'answer');
    try {
      if (!heard) {
        sendQuestion(ctx, question).catch((error: unknown) => {
          console.error(`Sending question ${question.id} to session ${answererId} failed`, error);
        });
      }
      const ended = new AbortController();
      question.answer.then(
        () => {
          ended.abort();
        },
        () => undefined,
      );
      await timeOrAbort(ctx.limits.waitMs, ended.signal, question.withdrawn, signal);
    } finally {
      resume();
    }
    const delivered = question.state === 'delivered';
    if (withdrawQuestion(question.id) || question.withdrawn.aborted) {
      publishSessionUpdated(caller.userId, caller.sessionId);
      return { state: 'unanswered', delivered, waitedMs: Date.now() - started };
    }
    return { state: 'answered', answer: await question.answer };
  };

const createAnswer =
  (caller: OrgCaller): HubOps['answer'] =>
  async (questionId, text) => {
    const id = questionId.toLowerCase();
    const asker = questionsFor(caller.sessionId).find((question) => question.id === id)?.askerId;
    if (asker === undefined || !answerQuestion(id, caller.sessionId, text)) {
      throw new HubToolError(
        'no open question with that questionId was asked of you. It may have been withdrawn: an agent stops waiting for an answer when the hub tool timeout runs out or its run ends.',
      );
    }
    messageFlow(caller.userId, caller.sessionId, asker, 'delegate');
    publishSessionUpdated(caller.userId, asker);
    return Promise.resolve();
  };

export const createHubOps = (ctx: HubContext): Omit<HubOps, OpsMadeElsewhere> => {
  const caller: OrgCaller = { userId: ctx.userId, sessionId: ctx.sessionId, agentId: ctx.agentId };
  setInbox(ctx.sessionId, async (text, fromSessionId) => {
    await toCaller(ctx, text, fromSessionId);
  });
  return {
    dispatch: createDispatch(ctx, caller),
    consult: createConsult(ctx, caller),
    wait: createWait(caller, ctx.limits),
    status: createStatus(caller),
    ask: createAsk(ctx, caller),
    answer: createAnswer(caller),
    questions: async () => Promise.resolve(questionsFor(caller.sessionId).map(askedOf)),
    taskUnderstanding: understandingOp(caller, async (to, text) => ctx.hubMessage(to, text, null)),
  };
};
