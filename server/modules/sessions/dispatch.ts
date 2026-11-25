import Session from '../../database/models/Session';
import type { SessionMode } from '../../../shared/validation/Session';
import { startTurn } from '../claude/execute';
import type { HubToolName } from '../../../shared/validation/Claude';
import type { SessionImage } from '../../../shared/validation/SessionImage';
import type { Message, PromptImage } from '../claude/turnInput';
import { handOverWithImages } from '../images/send';
import { toDelivered } from '../claude/context/libraryNote';
import {
  loadContextRows,
  loadRelevanceNotes,
  loadRelevanceRules,
} from '../claude/context/loadContext';
import { hubToolsFor } from '../claude/tools';
import type { HubToolSet } from '../claude/tools';
import { hubToolLimits } from '../claude/tools/settings';
import { findAgent } from '../library/agents';
import { LibraryError } from '../library/errors';
import { unwrapNote } from '../notes/errors';
import { resolveLaunchProject } from '../projects/launch';
import { sessionPlace } from './sessionPlace';
import { checkChildStart, makeChildPlace } from './childStart';
import type { Adopted } from './childStart';
import { storeNewSession } from './newSession';
import type { ChildWorktree } from './childWorktree';
import type { Replaced } from './replacementHandoff';
import { scratchPath } from '../projects/workspace';
import { hubSettings } from '../settings/hubSettings';
import { haikuPicker } from '../relevance/haikuPicker';
import type { RulePicker } from '../relevance/picker';
import { loadRedactor } from '../secrets/userRedactor';
import { accountForNewSession } from './account';
import { hubAttachOf } from './hubAttach';
import { opsMadeElsewhere } from './hubOpsElsewhere';
import { createHubOps } from './hubOps';
import type { HubContext } from './hubOps';
import { inboxOf } from './inbox';
import { carryingLibrary, readLibrary, refreshSeat, sessionGranted } from './libraryDelivery';
import type { LibraryAtMessage } from './libraryDelivery';
import { pickRelevantRules } from './relevance';
import { startInterrupted } from './startInterrupted';
import { turnStarter } from './turnStarter';
import type { Runner } from './turnStarter';
import { buildRunOptions } from './runOptions';
import type { Emit } from './noting';
import { ownedSession, publishSessionUpdated } from './sessions';
import { inSessionOrder } from './sessionOrder';
import { followDispatched } from './followDispatched';
import { deliver, holdDeliveries, runningTurn, sendInto, stopTurn } from './turns';
import type { Delivery, OnSent, StartTurn } from './turns';
export { hubAttachOf, setHubAttach } from './hubAttach';
export { setFollowDispatched } from './followDispatched';

/*
 * A user's message to an agent: one turn of one of the user's agents, inside one of that agent's
 * attached projects, its events streamed to whoever follows the session.
 *
 * A new session (no sessionId) names its agent and its project. The agent must be the user's and
 * the project attached to it (projects/launch.ts), and the user must have a Claude account with a
 * token. The session row is written with its owner, account (the one its first turn will resolve,
 * account.ts: its parent's pin or the nearest above, else its project's, else the default; every
 * turn resolves it again as it starts, claude/execute.ts), agent and project before the turn starts, and
 * its id is minted here; the owner's open clients are then sent its view (sessions.ts
 * publishSessionUpdated), as they are after a mode change below. Its title is the first message (sessionTitle, the user's secret values scrubbed from it,
 * secrets/redact.ts), or for a consultant, whose
 * first message opens with the hub's block, its agent's name and the question; every turn of the
 * session runs under that title.
 *
 * A continued session is looked up among the user's own; any other id, someone else's included,
 * answers the same notFound. It always runs the agent it was started with, in the project its row
 * names: nothing in the message can point it elsewhere, and the row changes only when the
 * session's own agent, given the change_project tool, moves it (hubProject.ts), to a project
 * attached to that agent or to no project. The row is read again each time a turn is prepared, so a
 * turn starts where the session was last moved to; while the session has a live git worktree in that
 * project, the turn runs in the worktree instead (sessionPlace.ts), and a worktree made or removed
 * mid-run moves the session at once (moveSession). A new session in a project may be started in a worktree made for it before its
 * first turn (DispatchInput.worktree, childWorktree.ts), or in the worktree of an idle session it replaces
 * (DispatchInput.replacesSessionId, worktreeHandoff.ts), both through childStart.ts. The launch is checked again, so a project
 * detached from the agent since, or a deleted agent or project, refuses it. A message for a session whose turn is still running
 * goes into that turn (turns.ts).
 *
 * A new session may also name no project (projectId null): it is stored with projectId null and
 * noProject true (migration 45), and every run of it works in the session's scratch folder
 * (projects/workspace.ts) under the same sandbox a project gets (claude/confine.ts), on the account its tree's pins or the user's
 * default name (account.ts). Any of the user's agents may be started that way; no attachment is checked, since there is no
 * project to attach. Its resume checks only that the agent still exists. A session whose projectId is null without the flag is an
 * orphan, its project deleted, and is refused as before: nothing ever runs one in a scratch folder. The folder is made, empty, as
 * each run starts and removed when that run closes, whatever its outcome, unless another run of the session is already in the
 * registry by then (turns.ts runningTurn); the removal takes the folder off its path at once and deletes it in the background, so
 * a next run that starts right away gets a fresh one. What the session said lives in the database
 * (claude/sessionStore.ts), so nothing is lost.
 *
 * Before a message is handed over, the hub asks the relevance picker which of the agent's RELEVANCE rules it calls for and appends the ones
 * the session has not been sent (relevance.ts): one path for a message that starts a turn and one that goes into a running turn. A
 * session's messages are handed over one at a time, in the order they arrived (sessionOrder.ts), while a running turn carries on untouched.
 *
 * A message sent with `interrupt` does not wait for the running turn's next tool boundary. In the
 * session's order like any other message, once the session is known to be the user's:
 *  1. the next turn's options are built, then the running turn is cancelled, before the picker, so
 *     the agent stops spending while the pick runs;
 *  2. the pick runs while the cancel settles; a picked rule is recorded and appended to the
 *     message exactly as for any other message;
 *  3. once the cancelled turn has ended, a new turn of the same session starts (resumed, same
 *     agent and project). Its first message holds, as text blocks in this order: the hub's note
 *     saying the previous step was interrupted (interruptNote.ts), the messages the stopped turn
 *     never delivered, in the order they arrived, and then the new message. Nothing is dropped or
 *     reordered, and those carried messages are reported delivered when the new turn starts them.
 *     A turnInterrupted event goes out before the new turn's events, after the stopped turn's
 *     turnEnd, so a client can mark the text the agent streamed before the stop as discarded.
 * Messages sent meanwhile wait behind the interrupt in the session's order; those that came before
 * it were handed to the running turn already and are carried with the rest (a message still being
 * picked for holds the interrupt's cancel back until its pick ends, at most the picker's cap). If the
 * turn finished on its own before the cancel reached it, or failed, the message starts a plain new
 * turn with no note, anything left undelivered ahead of it in the same first message. A turn stopped
 * before its agent was spawned (it waited for its services) gets no note and no turnInterrupted
 * either, since the model never saw it: its own first message leads the new turn's, then what was
 * sent into it, then the interrupt's message (startInterrupted.ts). With no turn running, or one that ended before the cancel was sent, it is a plain send.
 *
 * An interrupt may have no text: it has no message of its own, so the picker is not asked and
 * nothing is added after the carried messages. It stops the running step and starts the next turn
 * with the note and the messages the stopped turn had not delivered, only when there are some: with
 * nothing to carry it is a stop alone (turnInterrupted, no turn after it), and with no turn running
 * it does nothing. This is how a client that already sent its message mid-turn stops the step.
 *
 * A message to a continued session may carry images uploaded to it (imageIds), and then may have no
 * text; they are claimed once every check has passed (images/send.ts) and travel beside its text
 * through every path a text takes (claude/turnInput.ts). The picker is not asked about no text.
 *
 * onSent(sessionId, id) is told, once per message with text or images, the id the message has in its turn,
 * after the session exists and the message has been handed over: the id send() gave it when it went
 * into the running turn (the id its messageDelivered carries), else the id the turn it starts gave
 * its first message (no messageDelivered is reported for that one). It runs before the message's
 * rulesInjected and before any event of the turn the message starts, and before the running turn
 * can report the message delivered; for an interrupt it follows the stopped turn's turnInterrupted.
 * It is how the socket answers its `sent` to the sending connection alone (ws/sessions.ts); hub
 * dispatches pass none.
 *
 * A message for a paused session (pause.ts) is handed over the same way, the pick and onSent
 * included, and turns.ts holds it instead of delivering it, under the id onSent is told. An
 * interrupt still stops the running turn; the turn it would start is held like any message.
 *
 * fromSessionId names the session that sent the message through its hub tools (hubOps.ts): a
 * dispatch, a report, a question. It is kept with the message to the row the CLI stores for it
 * (turns.ts), so a reloaded transcript says who sent it (transcript.ts); absent, the message is the
 * owner's or the hub's own. A turn an interrupt starts is one message of several blocks, stored as
 * one row, whose sender is the interrupt's, or with no text of its own, that of the last message.
 *
 * attach(sessionId) runs once every check has passed and before any event: it is how the caller
 * subscribes the connection to the session, and it returns where the events go. Turns keep running
 * when that connection goes away; their transcript and usage are stored either way.
 *
 * An agent granted hub tools (claude/tools/, org/reach.ts grantedHubTools: by its org chart lines,
 * or by attaching an attach-granted one to it) gets the ones it is granted when each message
 * arrives, bound to its own session and user (hubOps.ts): what it dispatches through them comes
 * back here with the same runner, picker and attach, a new session recording the dispatching
 * session as its parent (parentSessionId). The session is busy for the turns (turns.ts) from the
 * moment a message is queued until it is handed over, so the hub can tell when a dispatched
 * session has settled.
 *
 * The library (the agent's definition, ALWAYS rules, runbook lines and the hub's text about its
 * lines in the org chart, context/lineContext.ts) is read again for each message. The CLI replays
 * the system prompt a session started with, so what changed since the session was last told goes
 * with the message as a note (libraryDelivery.ts, context/libraryNote.ts): an edit reaches a
 * running session on the next message it is handed, and the hub tools it is served change with it.
 *
 * A session's mode (shared/validation/Session.ts) is set when it starts and stored on its row; every
 * turn runs under the stored mode. A consult session, one an agent asked through consult_agent, is
 * read-only (runOptions.ts), gets no hub tools and no text about its own lines, since it can use
 * neither. A brief session, a delegate writing its back brief (hubOps.ts), gets both like a work
 * session, and the mode hook refuses its hub tools until it is approved. The approval is the one
 * change of mode: a message to a continued session can carry the mode it switches to, which is
 * stored in the session's order, before the turn that message starts is built; a turn already
 * running keeps the mode it started with. Each turn's mode is noted for its report (reports.ts).
 *
 * A hub message (sendHubMessage: a wake-up, a question, a hand-over's note or take-back) goes
 * through the session's inbox when its hub tools were built in this process (inbox.ts), and
 * otherwise, for a session that has not run since the hub started, through dispatch with the hub's
 * own attach: its events are published to the session's channel with no connection subscribed by
 * it. The transport sets that attach when the app is built (transport/app.ts); until then, which is
 * every unit that runs without the app, the events are dropped and the turn still stores its
 * transcript. A client that subscribes later gets the events from then on and reloads the rest.
 */

export type { Runner } from './turnStarter';

// Either a new session of this agent in this project (null: no project, see the header), or a
// session the user already has, with the ids of the images the message carries (see the header).
export type DispatchTarget =
  { sessionId: string; imageIds?: Array<string> } | { agentId: number; projectId: number | null };

// What onSent is told (see the header).
export type Sent = (sent: { sessionId: string; id: string }) => void;

export type DispatchInput = DispatchTarget & {
  userId: number;
  // empty only with interrupt or images (see the header); a new session needs text
  text: string;
  // a new session only: the session whose agent dispatched it through the hub tools
  parentSessionId?: string;
  // a new session: what it may do, absent is work; a continued one: the mode it switches to
  mode?: SessionMode;
  // a new session only: its title, when it is not to be made from the first message (a consultant's)
  title?: string;
  // a new session only: its id, minted by the caller (a verifier's, board/verify.ts); absent, here
  newSessionId?: string;
  // a new session in a project only: the git worktree it starts in (see startSession)
  worktree?: ChildWorktree;
  // a new session in a project only: the session whose worktree it takes over (worktreeHandoff.ts), with
  // its dispatcher's handoff; never with worktree
  replaces?: Replaced;
  adopted?: Adopted; // a new session only: its row exists (handOff.ts), so it is updated
  // a new session only: the card it was sent for (sessions.sentForTaskId); the caller checked it saw it
  sentForTaskId?: number;
  // true sends the message without running the relevance picker (relevance.ts)
  skipRelevance?: boolean;
  // true stops the running turn and delivers the message at once (see the header)
  interrupt?: boolean;
  // a continued session only: true for the owner's own message, which brings a retired session back
  // (sessionEdit.ts); absent for a hub or agent message, which leaves it retired
  revive?: boolean;
  // told the message's id once it is handed over (see the header)
  onSent?: Sent;
  // the session that sent the message (see the header); absent for the owner's or the hub's own
  fromSessionId?: string;
  attach: (sessionId: string) => Emit;
};

const TITLE_LENGTH = 80;

// A session's title, made from the message that starts it: whitespace collapsed to single spaces,
// cut to TITLE_LENGTH characters (whole code points, so no character is split in half).
export const sessionTitle = (text: string): string =>
  Array.from(text.replaceAll(/\s+/g, ' ').trim()).slice(0, TITLE_LENGTH).join('').trimEnd();

interface Handover {
  userId: number;
  agentId: number;
  sessionId: string;
  text: string;
  // the images the message carries (images/send.ts claimImages); empty for most messages
  images: Array<PromptImage>;
  skipRelevance: boolean;
  interrupt: boolean;
  emit: Emit;
  // tells the sender the message's id; absent when the dispatch gave no onSent
  onSent: OnSent | undefined;
  // makes the starter of a new turn; called only when the message has to start one
  prepare: () => Promise<StartTurn>;
  resume: boolean;
  // the session that sent the message, null for the owner's or the hub's own
  from: string | null;
  // the library as it stands and what the session was last told of it (libraryDelivery.ts); null
  // for a new session, whose first prompt is the library as it stands
  library: LibraryAtMessage | null;
}

// onSent for dispatch.ts's callers, bound to the session the message is for.
const reportTo = (sessionId: string, onSent: Sent | undefined): OnSent | undefined =>
  onSent === undefined ? undefined : (id) => onSent({ sessionId, id });

// Into the running turn, or as a new turn when there is none (or it ended meanwhile).
const sendOrStart = async (
  delivery: Delivery,
  text: Message,
  prepare: () => Promise<StartTurn>,
  resume: boolean,
): Promise<'sent' | 'started'> => {
  const id = sendInto(delivery.sessionId, text, delivery.from ?? null);
  if (id !== null) {
    delivery.onSent?.(id);
    return 'sent';
  }
  return deliver(delivery, text, await prepare(), resume);
};

/*
 * Hands one message to its session: the relevance picker first (relevance.ts), then into the
 * running turn or as a new turn. A turn that ended while the picker ran is no obstacle: send()
 * then answers null and the message starts a turn. An interrupt cancels the running turn before
 * the pick and starts the next turn once it has ended (see the header). rulesInjected goes out
 * once the message is handed over, before any event of the turn it starts.
 */
const handOver = async (
  {
    userId,
    agentId,
    sessionId,
    text,
    images,
    skipRelevance,
    interrupt,
    emit,
    onSent,
    prepare,
    resume,
    from,
    library,
  }: Handover,
  relevant: {
    rules: Awaited<ReturnType<typeof loadRelevanceRules>>;
    notes: Awaited<ReturnType<typeof loadRelevanceNotes>>;
  },
  picker: RulePicker,
): Promise<void> => {
  // an interrupt with no text or images has no message to send (see the header)
  const textless = text === '' && images.length === 0;
  // The next turn's options are built before the cancel, so a failure there stops nothing; then the
  // cancel goes out ahead of the pick.
  const next = interrupt && runningTurn(sessionId) !== undefined ? await prepare() : null;
  const stopping = next === null ? null : stopTurn(sessionId);
  const [picked, stopped] = await Promise.all([
    pickRelevantRules(
      {
        userId,
        agentId,
        sessionId,
        text,
        ...relevant,
        skip: skipRelevance || text === '',
      },
      picker,
    ),
    stopping,
  ]);
  if (textless && (stopped === null || next === null)) return;
  // the library note goes after the rules block, on a message that has words to carry it
  const where = await carryingLibrary(
    { sessionId, library: textless ? null : library },
    picked.text,
    async (body) => {
      const message: Message = images.length === 0 ? body : { text: body, images };
      return stopped !== null && next !== null
        ? startInterrupted(stopped, {
            sessionId,
            userId,
            agentId,
            text: textless ? null : message,
            start: next,
            emit,
            onSent: textless ? undefined : onSent,
            from,
          })
        : sendOrStart(
            { sessionId, userId, agentId, onSent, from },
            message,
            async () => next ?? prepare(),
            resume,
          );
    },
  );
  if (picked.injected.length > 0) {
    emit({
      type: 'rulesInjected',
      sessionId,
      rules: picked.injected,
      delivery: where === 'sent' ? 'midTurn' : 'newTurn',
    });
  }
  await picked.track();
};

/*
 * The granted hub tools, bound to this session, its user, its agent (whose seat in the org chart
 * decides what the tools reach) and the attach its messages came with, under the hub's tool limits
 * as they stand now (claude/tools/settings.ts); null when none are granted. What they dispatch runs
 * through dispatch() with this dispatch's runner and picker; a question they ask goes out through
 * sendHubMessage.
 */
const hubToolsOf = async (
  granted: Array<HubToolName>,
  { userId, sessionId, agentId, attach }: Omit<HubContext, 'dispatch' | 'hubMessage' | 'limits'>,
  runner: Runner,
  picker: RulePicker,
): Promise<HubToolSet | null> => {
  if (granted.length === 0) return null;
  const limits = hubToolLimits(await hubSettings());
  const ops = createHubOps({
    userId,
    sessionId,
    agentId,
    attach,
    limits,
    dispatch: async (input, text, attachChild, fromSessionId) =>
      // oxlint-disable-next-line typescript/no-use-before-define -- dispatch is defined below and only called later, at run time
      dispatch(
        {
          ...input,
          text,
          attach: attachChild,
          ...(fromSessionId === null ? {} : { fromSessionId }),
        },
        runner,
        picker,
      ),
    // oxlint-disable-next-line typescript/no-use-before-define -- defined below with dispatch, and only called later, at run time
    hubMessage: async (to, text, fromSessionId, imageIds = []) =>
      deliverHubMessage(userId, to, { text, fromSessionId, imageIds }),
  });
  return hubToolsFor(
    granted,
    {
      ...ops,
      ...opsMadeElsewhere(
        { userId, sessionId, agentId },
        limits,
        (text) => {
          // oxlint-disable-next-line typescript/no-use-before-define -- defined below, and only called later, at run time
          moveSession(userId, sessionId, text);
        },
        (image) => {
          attach(sessionId)({ type: 'imageAdded', sessionId, image });
        },
      ),
    },
    limits,
  );
};

const startSession = async (
  {
    userId,
    agentId,
    projectId,
    text: given,
    parentSessionId,
    mode = 'work',
    title: givenTitle,
    newSessionId,
    skipRelevance = false,
    interrupt = false,
    onSent,
    fromSessionId,
    attach,
    worktree,
    replaces,
    sentForTaskId,
    adopted,
  }: DispatchInput & { agentId: number; projectId: number | null },
  runner: Runner,
  picker: RulePicker,
): Promise<string> => {
  const agent = await findAgent(userId, agentId);
  const id = newSessionId ?? crypto.randomUUID();
  const noProject = projectId === null;
  await checkChildStart({ userId, projectId, mode }, { worktree, replaces });
  const launched = noProject
    ? { cwd: scratchPath(id), gitDir: undefined }
    : await resolveLaunchProject(userId, agent.id, projectId);
  const accountId = await accountForNewSession(userId, {
    parentSessionId: parentSessionId ?? null,
    projectId,
  });
  const title = sessionTitle((await loadRedactor(userId)).text(givenTitle ?? given));
  const consult = mode === 'consult';
  // what the agent is served and told now; every later message works both out again
  // a failed read is thrown as the database's own error, which the socket logs (ws/sessions.ts)
  const library = unwrapNote(await readLibrary(agent, userId, consult, projectId));
  const { lineContext, rows, items } = library;
  const granted = unwrapNote(
    await sessionGranted(library.granted, { userId, sessionId: id, agentId: agent.id, consult }),
  );
  const hubTools = consult
    ? null
    : await hubToolsOf(
        granted,
        { userId, sessionId: id, agentId: agent.id, attach },
        runner,
        picker,
      );
  const relevant = {
    rules: await loadRelevanceRules(agent, projectId),
    notes: await loadRelevanceNotes(agent, projectId),
  };
  // a session a paused one dispatches is created paused, under the same root, decided from the
  // parent's row under a lock in the insert's own transaction (newSession.ts, pause.ts), and its
  // first message waits for the resume; an adopted row (hand-off) already carries its own pause
  const inheritedHold = await storeNewSession(
    {
      id,
      accountId,
      userId,
      agentId: agent.id,
      projectId,
      noProject,
      title,
      parentSessionId: parentSessionId ?? null,
      sentForTaskId: sentForTaskId ?? null,
      lineContext,
      grantedHubTools: granted,
      deliveredLibrary: toDelivered(items),
      mode,
    },
    adopted !== undefined,
  );
  if (inheritedHold?.flags.owner === true) holdDeliveries(id, userId, 'owner');
  if (inheritedHold?.flags.agent === true) holdDeliveries(id, userId, 'agent');
  const made =
    projectId === null
      ? null
      : await makeChildPlace({ userId, sessionId: id, projectId }, { worktree, replaces, adopted });
  const { cwd, gitDir } = made ?? launched;
  const text = made === null ? given : `${given}\n\n${made.note}`;
  const options = await buildRunOptions(agent, cwd, title, {
    hubTools,
    lineContext,
    mode,
    rows,
    gitDir,
  });
  // before any event of the new session, so a page following its dispatcher misses none of them
  if (parentSessionId !== undefined) followDispatched(userId, parentSessionId, id);
  publishSessionUpdated(userId, id);
  const emit = attach(id);
  const start = turnStarter(
    { sessionId: id, userId, options, mode, emit, scratch: noProject },
    runner,
  );
  return inSessionOrder(userId, id, async () => {
    await handOver(
      {
        userId,
        agentId: agent.id,
        sessionId: id,
        text,
        images: [],
        skipRelevance,
        interrupt,
        emit,
        onSent: reportTo(id, onSent),
        prepare: async (): Promise<StartTurn> => Promise.resolve(start),
        resume: false,
        from: fromSessionId ?? null,
        library: null,
      },
      relevant,
      picker,
    );
    return id;
  });
};

const gone = (): LibraryError =>
  new LibraryError("This session's agent or project no longer exists", 'notFound');

// Everything from the ownership check on runs in the session's order (inSessionOrder).
const continueSession = async (
  {
    userId,
    sessionId,
    text,
    mode,
    skipRelevance = false,
    interrupt = false,
    revive = false,
    onSent,
    fromSessionId,
    attach,
    imageIds = [],
  }: DispatchInput & { sessionId: string; imageIds?: Array<string> },
  runner: Runner,
  picker: RulePicker,
): Promise<string> =>
  inSessionOrder(userId, sessionId, async () => {
    const session = await ownedSession(userId, sessionId);
    const { agentId } = session;
    if (agentId === null) throw gone();
    const agent = await findAgent(userId, agentId);
    // checked now so a session that cannot run is refused before anything is sent; the folder a
    // turn actually runs in is worked out again when the turn is prepared (below)
    if ((await sessionPlace(userId, agentId, session)) === null) throw gone();
    if (mode !== undefined && mode !== session.mode) {
      await session.update({ mode });
      publishSessionUpdated(userId, session.id);
    }
    // only the owner's own message brings a retired session back (sessionEdit.ts); a hub or agent
    // message leaves it retired, or a report would repopulate a list the owner cleared. updatedAt
    // stays the last activity
    if (revive && session.retired) {
      await Session.update({ retired: false }, { where: { id: session.id, userId }, silent: true });
      publishSessionUpdated(userId, session.id);
    }
    // The library as it stands for this message: the hub tools and org chart text are worked out
    // again, as the definition, rules and runbooks are read again, and what differs from what the
    // session was last told goes with the message (libraryDelivery.ts).
    const consult = session.mode === 'consult';
    const library = unwrapNote(await readLibrary(agent, userId, consult, session.projectId));
    const { lineContext, rows, items: now } = library;
    const granted = unwrapNote(
      await sessionGranted(library.granted, { userId, sessionId: session.id, agentId, consult }),
    );
    await refreshSeat(session, granted, lineContext);
    const relevant = {
      rules: await loadRelevanceRules(agent, session.projectId),
      notes: await loadRelevanceNotes(agent, session.projectId),
    };
    const emit = attach(session.id);
    // A running turn ignores options, so they are built only for a message that starts a turn:
    // here when none is running, or after the pick if the running one ended meanwhile. The session's
    // folder is read from its row each time: the run that ended meanwhile may have moved the
    // session (change_project), and this turn starts where it was moved to, not where the session
    // was when this message arrived, with that project's rules and runbooks (its glob rules are the
    // turn's hook). This message's note and relevance pick stay those of the project it arrived in;
    // the next message's note tells the session what the move changed.
    const prepare = async (): Promise<StartTurn> => {
      const current = await ownedSession(userId, sessionId);
      const place = await sessionPlace(userId, agentId, current);
      if (place === null) throw gone();
      const turnRows =
        current.projectId === session.projectId
          ? rows
          : unwrapNote(await loadContextRows(agent, current.projectId));
      return turnStarter(
        {
          sessionId: session.id,
          userId,
          // a session from before titles has none stored; it gets one made the same way, not saved
          options: await buildRunOptions(agent, place.cwd, session.title ?? sessionTitle(text), {
            hubTools: consult
              ? null
              : await hubToolsOf(
                  granted,
                  { userId, sessionId: session.id, agentId, attach },
                  runner,
                  picker,
                ),
            lineContext,
            mode: current.mode,
            rows: turnRows,
            gitDir: place.gitDir,
          }),
          mode: current.mode,
          emit,
          scratch: current.noProject,
        },
        runner,
      );
    };
    const ready = runningTurn(session.id) === undefined ? await prepare() : null;
    // taken last, so a check above that refuses the send leaves them where they were
    const told = reportTo(session.id, onSent);
    const added = (image: SessionImage): void => {
      emit({ type: 'imageAdded', sessionId: session.id, image });
    };
    await handOverWithImages(
      { userId, sessionId: session.id, imageIds },
      added,
      async (images, stamp) =>
        handOver(
          {
            userId,
            agentId,
            sessionId: session.id,
            text,
            images,
            skipRelevance,
            interrupt,
            emit,
            onSent: (id) => {
              stamp(id);
              told?.(id);
            },
            prepare:
              ready === null ? prepare : async (): Promise<StartTurn> => Promise.resolve(ready),
            resume: true,
            from: fromSessionId ?? null,
            library: { told: session.deliveredLibrary, now },
          },
          relevant,
          picker,
        ),
    );
    return session.id;
  });

// Runs the message and resolves with its session's id once the turn has started (or the message
// went into the running one), the relevance pick included. A refusal rejects with a LibraryError whose message is safe to show.
export const dispatch = async (
  input: DispatchInput,
  runner: Runner = startTurn,
  picker: RulePicker = haikuPicker,
): Promise<string> =>
  'sessionId' in input
    ? continueSession(input, runner, picker)
    : startSession(input, runner, picker);

/*
 * A hub message into the user's session, sent by another session or with null by the hub itself
 * (see the header). Either way it goes as a wake-up does: into the running run, else starting one,
 * held while the session is paused, and taking no place under the width limit or the seat's cap.
 * Resolves once the message is handed over; rejects as dispatch does, for a session that is gone.
 * `imageIds` are images of the session that wait for a message to take them (a forward,
 * images/forward.ts); they travel with the message through either path, as an owner's upload does,
 * which deliverHubMessage takes; sendHubMessage is it with none.
 */
export const deliverHubMessage = async (
  userId: number,
  sessionId: string,
  message: { text: string; fromSessionId: string | null; imageIds: Array<string> },
): Promise<void> => {
  const { text, fromSessionId, imageIds } = message;
  const inbox = inboxOf(sessionId);
  if (inbox !== undefined) {
    await inbox(text, fromSessionId, imageIds);
    return;
  }
  await dispatch({
    userId,
    sessionId,
    text,
    skipRelevance: true,
    interrupt: false,
    attach: hubAttachOf,
    imageIds,
    ...(fromSessionId === null ? {} : { fromSessionId }),
  });
};

/*
 * Moves a session's work to where it now belongs, at once: for a session whose git worktree was just
 * made or removed (worktrees/), whose current run is confined to the folder it started in. A run
 * going is interrupted with the hub's message, and the next one, which the interrupt starts, works
 * where the session's row and its worktree now say (sessionPlace, read when the turn is prepared);
 * with no run going, the message starts one there. Either way the step that was stopped counts as
 * one stretch of work with the next, so a dispatcher waiting on the session gets one report at the
 * end of both (turns.ts). Never throws: the change it follows is made already, and stays.
 */
export const moveSession = (userId: number, sessionId: string, text: string): void => {
  const going = runningTurn(sessionId) !== undefined;
  const sent = going
    ? dispatch({
        userId,
        sessionId,
        text,
        interrupt: true,
        skipRelevance: true,
        attach: hubAttachOf,
      }).then(() => undefined)
    : sendHubMessage(userId, sessionId, text, null);
  sent.catch((error: unknown) => {
    console.error(`Moving session ${sessionId} to its new folder failed`, error);
  });
};

export const sendHubMessage = async (
  userId: number,
  sessionId: string,
  text: string,
  fromSessionId: string | null,
): Promise<void> => deliverHubMessage(userId, sessionId, { text, fromSessionId, imageIds: [] });
