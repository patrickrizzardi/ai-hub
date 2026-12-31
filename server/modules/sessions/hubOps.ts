import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import type { FlowMessage } from '../../../shared/validation/Socket';
import { HubToolError } from '../claude/tools/contract';
import type {
  AgentReport,
  ConsultRequest,
  DispatchRequest,
  HubCaller,
  HubOps,
  OpsMadeElsewhere,
  StatusEntry,
} from '../claude/tools/contract';
import type { CreatedHeld } from '../claude/tools/pauseOutcome';
import type { HubToolLimits } from '../claude/tools/settings';
import { discardUnsentCopies, hasAttachments } from '../images/pass';
import type { AttachmentIds, PassedAttachments } from '../images/pass';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { addressableTarget, consultReach, delegateReach, hubVerifierTarget } from '../org/reach';
import type { AddressedTarget, DelegateReach, DelegateTarget } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { refuseHandedOff } from './handedOff';
import { briefedSend, briefedStart } from './backBrief';
import { contextLimitRefusal } from './contextLimit';
import { consultProject } from './consultProject';
import { cardSentFor, understandingOp } from './hubBoard';
import {
  answerAttachmentsMessage,
  consultMessage,
  questionMessage,
  wakeUpMessage,
} from './hubMessage';
import { copiesFor, sendWithCopies } from './hubAttachments';
import { setInbox } from './inbox';
import { forwardOps } from './hubForward';
import { suggestOps } from './hubSuggest';
import { toCaller, toLiveCaller } from './toCaller';
import {
  answerQuestion,
  markDelivered,
  markSent,
  openQuestion,
  questionsFor,
  withdrawQuestion,
} from './questions';
import type { Question } from './questions';
import { askedOf, runWait } from './waitRun';
import { timeOrAbort } from './timeOrAbort';
import { hasOwedReport, lastActivity, messageFlow, reportTo } from './reports';
import type { Replaced } from './replacementHandoff';
import { pauseOf } from './runState';
import { markSessionWaiting, publishSessionUpdated, sessionsBelow } from './sessions';
import { reservePlaces } from './places';
import { pausedAll } from './allHold';
import { flushed } from './heldStore';
import { busyFor, holdFlagsOf, isBusy, runningTurn, sendInto } from './turns';
import { escapePromptText } from '../notes/promptText';
import { UUID_PATTERN } from '../../../shared/utils/patterns';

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
          // true: the autoNameSessions setting may rename the session when the session list shows it as a row
          nameWithHaiku?: boolean;
          // the git worktree the new session starts in (dispatch.ts ChildWorktree)
          worktree?: { branch: string; base?: string | undefined };
          // the session whose worktree the new one takes over (worktreeHandoff.ts)
          replaces?: Replaced;
          // the card the session is sent for (sessions.sentForTaskId), checked against the caller's sight
          sentForTaskId?: number;
          // the call's text as given (sessions.originalBrief), before the hub adds anything to it; a new consultant carries it too
          brief?: string;
          // attachments of the caller's session to pass on with the first message (images/pass.ts)
          passed?: PassedAttachments;
        }
      | {
          userId: number;
          sessionId: string;
          interrupt: boolean;
          skipRelevance: boolean;
          // the mode the session switches to before this message; absent is no change
          mode?: SessionMode;
          // attachments of the caller's session to pass on with the message (images/pass.ts)
          passed?: PassedAttachments;
          imageIds?: Array<string>;
          fileIds?: Array<string>;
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
    attachments?: AttachmentIds,
  ) => Promise<void>;
}

const UUID = UUID_PATTERN;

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

// The session the caller may hold, resume or kill: one it may address, or a hub verifier session of a
// card it leads (org/reach.ts hubVerifierTarget), which no org line reaches.
export const controllable = async (
  caller: OrgCaller,
  targetId: string,
): Promise<AddressedTarget | null> =>
  (await reachable(caller, targetId)) ??
  (UUID.test(targetId) ? hubVerifierTarget(caller, targetId.toLowerCase()) : null);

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

// The attachments a dispatch passes on, named for the agent that sends them; none when it gives none.
const passedOf = async (
  caller: OrgCaller,
  ids: Array<string> | undefined,
): Promise<{ passed?: PassedAttachments }> =>
  ids === undefined || ids.length === 0
    ? {}
    : { passed: { ids, senderAgentName: (await findAgent(caller.userId, caller.agentId)).name } };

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
        ...(await passedOf(caller, request.attachmentIds)),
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
  const sentFor = await cardSentFor(caller, request.taskId);
  const { text, mode, title } = briefedStart(seat.backBrief, request.text, request.statedBrief);
  return {
    input: {
      userId: caller.userId,
      agentId: request.agentId,
      projectId: request.projectId,
      parentSessionId: caller.sessionId,
      mode,
      // named in the background when the session list shows it as a row (sessionNamer.ts)
      nameWithHaiku: true,
      ...(title === undefined ? {} : { title }),
      ...(request.worktree === undefined ? {} : { worktree: request.worktree }),
      ...(replaced === null ? {} : { replaces: replaced }),
      sentForTaskId: sentFor,
      brief: [request.text, request.statedBrief].filter((part) => part !== undefined).join('\n\n'),
      ...(await passedOf(caller, request.attachmentIds)),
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
      input: {
        userId: caller.userId,
        sessionId,
        interrupt: false,
        skipRelevance: false,
        ...(await passedOf(caller, request.attachmentIds)),
      },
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
      ...(await passedOf(caller, request.attachmentIds)),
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
  const ownerWide = pausedAll(userId);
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
    // rejects when the send failed, so the report stays owed (reports.ts wakeDispatcher)
    wake: async (report: AgentReport): Promise<void> => {
      try {
        await toLiveCaller(ctx, wakeUpMessage(report), report.sessionId);
      } catch (error) {
        console.error(`Waking session ${ctx.sessionId} with a report failed`, error);
        throw error;
      }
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
    return runWait(caller, { ids, observed, until, signal, waitMs });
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
  resultOwed: hasOwedReport(session.id),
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

/*
 * Puts a question nobody's wait took in front of the session asked: into its running run, marked
 * delivered when the SDK reports the message delivered; else as the first message of a new run,
 * which has nothing queued ahead of it and is delivered as the run starts. A paused session holds
 * it instead (turns.ts), and starts no run.
 */
const sendQuestion = async (
  ctx: HubContext,
  question: Question,
  copies: AttachmentIds,
): Promise<void> => {
  const text = questionMessage(askedOf(question), hasAttachments(copies) ? 'attached' : 'none');
  // attachments travel only through a hub message to the session, which claims them (inbox.ts)
  const sendId = hasAttachments(copies)
    ? null
    : sendInto(question.answererId, text, question.askerId);
  if (sendId !== null) {
    markSent(question.id, sendId);
    // a question held for a paused answerer is stored before the asker waits on it
    await flushed(question.answererId);
    return;
  }
  const opensRun = !isBusy(question.answererId);
  await sendWithCopies(ctx.hubMessage, {
    sender: ctx,
    to: question.answererId,
    text,
    copies,
  });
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
  async (text, signal, attachmentIds) => {
    const answererId = await askable(caller);
    const asker = await findAgent(caller.userId, caller.agentId);
    // a refused id ends the call before a question opens or anything is sent
    const copies = await copiesFor(caller, answererId, attachmentIds);
    const opened = openQuestion({
      askerId: caller.sessionId,
      askerName: asker.name,
      answererId,
      text,
      attachmentIds: [...copies.imageIds, ...copies.fileIds],
    });
    if (opened === null) {
      await discardUnsentCopies(caller.userId, answererId, copies);
      throw new HubToolError('you already have a question open; wait for its answer first.');
    }
    const { question, heard } = opened;
    const started = Date.now();
    let resume = (): void => undefined;
    try {
      messageFlow(caller.userId, caller.sessionId, answererId, 'delegate');
      // the caller's run is blocked here, which its session view shows as waiting (runState.ts)
      // for an ask this is also the push of the question just opened
      resume = markSessionWaiting(caller.userId, caller.sessionId, 'answer');
      // a wait that heard the question shows it as text only: the attachments need the message
      if (!heard || hasAttachments(copies)) {
        sendQuestion(ctx, question, copies).catch((error: unknown) => {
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
    } catch (error) {
      if (withdrawQuestion(question.id)) publishSessionUpdated(caller.userId, caller.sessionId);
      throw error;
    } finally {
      resume();
    }
    const delivered = question.state === 'delivered';
    if (withdrawQuestion(question.id) || question.withdrawn.aborted) {
      publishSessionUpdated(caller.userId, caller.sessionId);
      return {
        state: 'unanswered',
        delivered,
        takenBack: question.takenBack,
        waitedMs: Date.now() - started,
      };
    }
    return { state: 'answered', answer: await question.answer };
  };

const NO_OPEN_QUESTION =
  'no open question with that questionId was asked of you. It may have been withdrawn: an agent stops waiting for an answer when the hub tool timeout runs out or its run ends.';

/*
 * The attachments go in a hub message to the asker, sent before the answer is given so that a
 * refused id or a failed send leaves the question open and nothing behind; the asker's run, blocked
 * in its ask_agent call, takes the message right after the call returns.
 */
const createAnswer =
  (ctx: HubContext, caller: OrgCaller): HubOps['answer'] =>
  async (questionId, text, attachmentIds) => {
    const id = questionId.toLowerCase();
    const asker = questionsFor(caller.sessionId).find((question) => question.id === id)?.askerId;
    if (asker === undefined) throw new HubToolError(NO_OPEN_QUESTION);
    const copies = await copiesFor(caller, asker, attachmentIds);
    if (hasAttachments(copies)) {
      const sender = {
        name: (await findAgent(caller.userId, caller.agentId)).name,
        sessionId: caller.sessionId,
      };
      await sendWithCopies(ctx.hubMessage, {
        sender: caller,
        to: asker,
        text: answerAttachmentsMessage(sender),
        copies,
      });
    }
    if (!answerQuestion(id, caller.sessionId, text)) throw new HubToolError(NO_OPEN_QUESTION);
    messageFlow(caller.userId, caller.sessionId, asker, 'delegate');
    publishSessionUpdated(caller.userId, asker);
    return Promise.resolve();
  };

export const createHubOps = (ctx: HubContext): Omit<HubOps, OpsMadeElsewhere> => {
  const caller: OrgCaller = { userId: ctx.userId, sessionId: ctx.sessionId, agentId: ctx.agentId };
  setInbox(ctx.sessionId, async (text, fromSessionId, attachments) => {
    await toCaller(ctx, text, fromSessionId, attachments);
  });
  return {
    ...forwardOps(caller, ctx.hubMessage),
    ...suggestOps(caller, ctx.hubMessage),
    dispatch: createDispatch(ctx, caller),
    consult: createConsult(ctx, caller),
    wait: createWait(caller, ctx.limits),
    status: createStatus(caller),
    ask: createAsk(ctx, caller),
    answer: createAnswer(ctx, caller),
    questions: async () => Promise.resolve(questionsFor(caller.sessionId).map(askedOf)),
    taskUnderstanding: understandingOp(caller, async (to, text) => ctx.hubMessage(to, text, null)),
  };
};
