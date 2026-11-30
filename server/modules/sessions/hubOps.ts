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
import type { CreatedHeld } from '../claude/tools/pauseOutcome';
import type { HubToolLimits } from '../claude/tools/settings';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { addressableTarget, consultReach, delegateReach } from '../org/reach';
import type { AddressedTarget, DelegateReach, DelegateTarget } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { refuseHandedOff } from './handedOff';
import { briefedSend, briefedStart } from './backBrief';
import { contextLimitRefusal } from './contextLimit';
import { consultProject } from './consultProject';
import { cardSentFor, understandingOp } from './hubBoard';
import { consultMessage, questionMessage, wakeUpMessage } from './hubMessage';
import { awaitTakeBack, setInbox } from './inbox';
import { forwardOps } from './hubForward';
import { toCaller, toLiveCaller } from './toCaller';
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
import { holdSignal } from './holdSignal';
import { heldNow } from './holdState';
import { timeOrAbort } from './timeOrAbort';
import { awaitReport, lastActivity, messageFlow, observeReport, reportTo } from './reports';
import type { ReportWaiter } from './reports';
import type { Replaced } from './replacementHandoff';
import { pauseOf } from './runState';
import { markSessionWaiting, publishSessionUpdated, sessionsBelow } from './sessions';
import { reservePlaces } from './places';
import { coveredByAllHold } from './allHold';
import { flushed } from './heldStore';
import { busyFor, holdFlagsOf, isBusy, runningTurn, sendInto } from './turns';
import { escapePromptText } from '../notes/promptText';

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
 * dispatcher's to address, not the caller's, with two exceptions: a stop aimed at a session also
 * stops every session below it, at any depth (stop.ts), and agent_status and wait_for_agents may
 * be given the id of any session below the caller at any depth (belowSight), to see it and observe
 * its report without taking it. A session the user started, a sibling's and another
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
          // the call's text as given (sessions.originalBrief), before the hub adds anything to it; a new consultant carries it too
          brief?: string;
        }
      | {
          userId: number;
          sessionId: string;
          interrupt: boolean;
          skipRelevance: boolean;
          // the mode the session switches to before this message; absent is no change
          mode?: SessionMode;
          imageIds?: Array<string>;
        },
    text: string,
    attach: (sessionId: string) => Emit,
    fromSessionId: string | null,
  ) => Promise<string>;
  // dispatch.ts's sendHubMessage for the caller's user, which reaches a session idle since a restart
  hubMessage: (
    sessionId: string,
    text: string,
    fromSessionId: string | null,
    imageIds?: Array<string>,
  ) => Promise<void>;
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

/*
 * Sight of the sessions below the caller's own delegates: any session dispatched below the caller at
 * any depth, along the same walk kill_agent follows (sessions.ts sessionsBelow; a session the owner
 * handed over is the owner's own and left out). The caller's own children are not part of it: they
 * stay behind their org line (mayAddress), so a removed line still cuts them off. It gives sight only, in agent_status and
 * wait_for_agents: a send, kill, stop, pause or resume still needs mayAddress. The walk runs once,
 * on the first id that is not a direct child; O(tree size) queries then.
 */
const belowSight = (caller: OrgCaller): ((id: string) => Promise<boolean>) => {
  let below: Promise<Set<string>> | null = null;
  return async (id) => {
    below ??= sessionsBelow(caller.userId, caller.sessionId, { skipHandedOver: true }).then(
      (ids) => new Set(ids),
    );
    if (!(await below).has(id)) return false;
    const row = await Session.findOne({
      attributes: ['parentSessionId'],
      where: { id, userId: caller.userId },
    });
    return row !== null && row.parentSessionId !== caller.sessionId;
  };
};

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
  targets.map(({ name, agentId }) => `${escapePromptText(name)} (agentId ${agentId})`).join(', ');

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
    const refusal = await contextLimitRefusal({ sessionId, ...seat });
    if (refusal !== null) throw new HubToolError(refusal);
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
      brief: request.text,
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
      // marks it as dispatched for good, which the top-level list reads (sessions.ts findAllSessions)
      brief: request.text,
    },
    text: consultMessage(
      { name: asker.name, sessionId: caller.sessionId, hasProject: projectId !== null },
      request.text,
    ),
    seat,
    line: 'consult',
  };
};

// The holds a session just created stands under, each with who releases it; null when none holds it.
const createdHeldOf = (sessionId: string, userId: number): CreatedHeld | null => {
  const { owner, agent } = holdFlagsOf(sessionId);
  const ownerWide = coveredByAllHold(sessionId, userId);
  return owner || agent || ownerWide ? { owner, agent, ownerWide } : null;
};

// Hands a resolved request to dispatch.ts under both limits, the session's report bound to the caller.
const sendResolved = async (
  ctx: HubContext,
  { input, text, seat, line }: Resolved,
): Promise<{ sessionId: string; held: CreatedHeld | null }> => {
  // the hub's report of the dispatched session's work comes back to this caller
  const wakeCaller = {
    to: ctx.sessionId,
    wake: (report: AgentReport): void => {
      toLiveCaller(ctx, wakeUpMessage(report), report.sessionId).catch((error: unknown) => {
        console.error(`Waking session ${ctx.sessionId} with a report failed`, error);
      });
    },
  };
  // This attach travels down into the dispatched session's hub tools; only its own session reports
  // here, bound again on each call (a wake after it reported); the wake finds the live caller itself.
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
    // a new session made under a paused caller is created paused (pause.ts heldByPausedParent)
    return {
      sessionId,
      held: 'sessionId' in input ? null : createdHeldOf(sessionId, ctx.userId),
    };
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

// The sessions a wait is on: the ids given, each one the caller may address or (observed, not taken;
// see belowSight) one below its delegates, or with none given every running session it dispatched.
const waitTargets = async (
  caller: OrgCaller,
  sessionIds: Array<string> | undefined,
): Promise<{ ids: Array<string>; observed: Set<string> }> => {
  const ids: Array<string> = [];
  const observed = new Set<string>();
  if (sessionIds === undefined) {
    // no ids: every session the caller dispatched or asked that is running now
    for (const { id } of await dispatchedSessions(caller)) if (isBusy(id)) ids.push(id);
    return { ids, observed };
  }
  const above = await lineage(caller);
  const isBelow = belowSight(caller);
  for (const id of sessionIds) {
    const canonical = id.toLowerCase();
    if (!above.has(canonical) && UUID.test(canonical) && !(await mayAddress(caller, canonical))) {
      if (!(await isBelow(canonical))) throw notFound();
      observed.add(canonical);
    } else await addressable(caller, canonical, above);
    if (!ids.includes(canonical)) ids.push(canonical);
  }
  return { ids, observed };
};

const createWait =
  (caller: OrgCaller, { waitMs }: HubToolLimits): HubOps['wait'] =>
  async (sessionIds, until, signal) => {
    const { ids, observed } = await waitTargets(caller, sessionIds);
    // from the busy check to the waiter's registration nothing awaits, so no settle slips between
    const entries = new Map<string, WaitEntry>();
    // each with the owner taking it back (handover.ts), which ends the wait on it as a report would
    const pending = new Map<string, { waiter: ReportWaiter; back: TakeBackWaiter | null }>();
    for (const id of ids) {
      if (!isBusy(id)) {
        entries.set(
          id,
          observed.has(id)
            ? { sessionId: id, state: 'idle', below: true }
            : { sessionId: id, state: 'idle' },
        );
      } else if (observed.has(id)) pending.set(id, { waiter: observeReport(id), back: null });
      else {
        const waiter = awaitReport(id);
        pending.set(id, { waiter, back: awaitTakeBack(id, () => waiter.taken() !== null) });
      }
    }
    const enough = new AbortController();
    const reports = [...pending.values()].map(async ({ waiter, back }) =>
      back === null ? waiter.report : Promise.race([waiter.report, back.report]),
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
    // a hold on the caller ends the wait, at once when one stands already (holdWake.ts): the agents
    // it waits on may be held by the same hold and never report
    const held = holdSignal(caller.sessionId, caller.userId);
    if (pending.size > 0) {
      // the caller's run is blocked here, which its session view shows as waiting (runState.ts)
      const resume = markSessionWaiting(caller.userId, caller.sessionId, 'agents');
      try {
        await timeOrAbort(waitMs, enough.signal, signal, held.signal);
      } finally {
        // withdrawn on every way out, so no listener stays in the registry (holdWake.ts)
        held.stop();
        resume();
      }
    } else held.stop();
    // from here to the return nothing awaits, so a question asked after stop() is not heard by this
    // wait and goes out as a hub message instead (createAsk)
    listening.stop();
    const asked = questionsFor(caller.sessionId);
    for (const question of asked) markDelivered(question.id);
    // a report or take-back already handed over is this wait's; the rest go on to their dispatcher
    for (const [id, { waiter, back }] of pending) {
      back?.stop();
      const report = waiter.taken() ?? back?.taken() ?? null;
      if (waiter.taken() === null) waiter.cancel();
      entries.set(
        id,
        report === null
          ? {
              sessionId: id,
              state: 'running',
              runMs: busyFor(id) ?? 0,
              ...(heldNow(id, caller.userId) ? { held: true as const } : {}),
            }
          : { sessionId: id, state: 'finished', report },
      );
    }
    const listed = ids.flatMap((id) => {
      const entry = entries.get(id);
      return entry === undefined ? [] : [entry];
    });
    return [
      ...asked.map((question): WaitEntry => ({ state: 'question', ...askedOf(question) })),
      ...listed,
      // said only when the hold cut the wait short of a result
      ...(held.signal.aborted && listed.some((entry) => entry.state === 'running')
        ? [{ state: 'heldEarly' } satisfies WaitEntry]
        : []),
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

// The sessions the caller dispatched or asked that it may still address (see the header), oldest
// first. O(1) queries.
const dispatchedSessions = async (caller: OrgCaller): Promise<Array<Session>> => {
  const [delegates, consultants] = await Promise.all([
    delegateReach(caller.userId, caller.agentId),
    consultReach(caller.userId, caller.agentId),
  ]);
  const agentIds = ({ targets }: DelegateReach): Array<number> =>
    targets.map((target) => target.agentId);
  return Session.findAll({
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
};

const createStatus =
  (caller: OrgCaller): HubOps['status'] =>
  async (sessionIds) => {
    if (sessionIds === undefined) return (await dispatchedSessions(caller)).map(statusOf);
    const ids: Array<string> = [];
    const isBelow = belowSight(caller);
    for (const id of sessionIds) {
      const canonical = id.toLowerCase();
      if (
        !(await mayAddress(caller, canonical)) &&
        !(UUID.test(canonical) && (await isBelow(canonical)))
      ) {
        throw notFound();
      }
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
    // a question held for a paused answerer is stored before the asker waits on it
    await flushed(question.answererId);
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
  setInbox(ctx.sessionId, async (text, fromSessionId, imageIds) => {
    await toCaller(ctx, text, fromSessionId, imageIds);
  });
  return {
    ...forwardOps(caller, ctx.hubMessage),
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
