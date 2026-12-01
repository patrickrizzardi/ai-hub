import type { UUID } from 'node:crypto';
import type { Options, Query, SDKResultMessage, WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import Session from '../../database/models/Session';
import { NO_REDACTION } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
import { hubSettings } from '../settings/hubSettings';
import {
  CONTEXT_NUDGE_MESSAGE,
  CONTEXT_NUDGE_TEXT,
  RUN_NUDGE_MESSAGE,
  RUN_NUDGE_TEXT,
} from '../sessions/hubMessage';
import type { SessionEvent, SessionEventBody } from '../../../shared/validation/SessionEvent';
import { composeSystemPrompt, launchBlocks } from './platformPrompt';
import type { PromptPart } from './platformPrompt';
import { claimSession, markContextNudged } from './sessionRow';
import { sessionStore } from './sessionStore';
import { spawnCli } from './spawnCli';
import { createBlockStream } from './blockStream';
import type { BlockStream, TurnBlock } from './blockStream';
import { bashTimeoutEnv } from './bashTimeout';
import { cliEnv } from './settings';
import { accessOf, NO_SERVICES, redactingStore, turnAccount, turnRedaction } from './turnAccess';
import { NO_TOOLCHAINS } from '../toolchains/launch';
import type { LaunchToolchains } from '../toolchains/launch';
import { projectOrStopped, stoppedBeforeSpawn } from './stopBeforeSpawn';
import { connectTurnServers } from '../mcp/turnServers';
import type { RemoteMcpRef, TurnMcpServers } from '../mcp/turnServers';
import type { TurnServices } from './turnAccess';
import type { ProjectSettings } from './settings';
import { createTurnControl } from './turnControl';
import type { TurnControl } from './turnControl';
import { pushStamper } from '../images/send';
import { createTurnInput, promptOf } from './turnInput';
import type { Message, TurnInput, TurnPrompt } from './turnInput';
import { createContextTracker, contextEvent, contextWindow } from './contextTracker';
import type { ContextTracker } from './contextTracker';
import { notePlanLimits } from './planLimits';
import { classifyRunError, TurnError } from './runError';
import type { RunFailure } from './runError';
import { createRunWatch } from './runWatch';
import type { RunWatch, RunWatchActions } from './runWatch';
import { createModelWatch, stallNotice } from './turnNotice';
import type { ModelWatch } from './turnNotice';
import { createRequestLog } from './requestLog';
import type { RequestLog } from './requestLog';
import { createToolTracker } from './toolEvents';
import type { ToolTracker } from './toolEvents';
import type { HubToolSet } from './tools';
import { toolchainsBlock } from '../toolchains/prompt';
import { isCommandLifecycle } from './commandLifecycle';
import type { CommandLifecycle } from './commandLifecycle';
import { modelFamily, trackUsage } from './usage';
import { addResult } from './runOutcome';
import type { Outcome } from './runOutcome';
import type { TurnTokens, UsageTracker } from './usage';

/*
 * SessionRef: which conversation a call belongs to, and whose. `id` is a uuid the caller mints for
 * a new session and keeps for every later call. `resume` decides new vs existing: true continues
 * the transcript stored under `id`, absent or false starts a fresh conversation with that id. The
 * transcript is loaded from the sessionMessages table, so a resume does not depend on `cwd`.
 * An id that already belongs to another user is refused, for a fresh start and a resume alike.
 *
 * The Claude account is not the caller's to give: every turn works it out as it starts
 * (sessions/account.ts accountForTurn: the session's pin, an ancestor's, its project's, the
 * default), runs on that account's token from the secrets store, and writes it on the session row
 * as the account its latest turn used. So the account can change between turns of one session; a
 * turn already running finishes on the one it started with, and each usage row carries its own.
 */
export interface SessionRef {
  userId: number;
  id: string;
  resume?: boolean;
}

// A session once its turn has started: the account the turn runs on is known.
interface LiveSession extends SessionRef {
  accountId: number;
}

/*
 * RunOptions: the everyday knobs, different on almost every call, so there are no defaults:
 * model, effort, tools, cwd, systemPrompt and context are required on every call. systemPrompt is
 * the agent's own prompt (an empty string for none); context is what the hub injects after it
 * (composeContext, context/composeContext.ts; an empty list for none). startTurn puts the hub's
 * blocks in front of both and sends the three as one system prompt.
 * title is the session's title. Given one, the CLI does not spend an API call of its own per turn
 * on generating a title.
 * plugins, mcpServers and hooks are optional and simply absent when unused. maxTurns is the cap on
 * the run's turns: an agent's run carries the hub's Max turns setting (sessions/runOptions.ts); absent,
 * spawnCli's defaultSettings.maxTurns applies.
 * remoteMcp are the remote MCP servers attached to the agent for a work session (mcp/turnServers.ts):
 * the turn connects them from the hub and adds their tools to `tools`, a failed one is told to the
 * agent in its prompt. They carry no key; it is opened in the secrets store only for the connection.
 * hubTools are the hub's own tools this turn's agent gets (tools/index.ts), already bound to the
 * calling session, with the timeout the CLI is to put on each call; startTurn serves them to the
 * CLI as the in-process server `hub`. Their names must also be in `tools`, which is what lets the
 * CLI run them.
 * readOnlyProject mounts the folder read-only (confine.ts; absent or false, read-write, refused for
 * a shared folder). gitDir is set when cwd is the session's worktree or a shared folder that is the
 * hub's checkout: the repository it is checked out of, mounted read-only beside it in the sandbox.
 */
export type RunOptions = Required<Pick<Options, 'model' | 'effort' | 'cwd' | 'title'>> &
  Pick<Options, 'plugins' | 'mcpServers' | 'hooks' | 'maxTurns'> & {
    // a plain list only (no preset), because startTurn() mirrors it into allowedTools
    tools: Array<string>;
    hubTools?: HubToolSet;
    remoteMcp?: Array<RemoteMcpRef>;
    readOnlyProject?: boolean;
    gitDir?: string;
    // the agent's own prompt, a plain string; the hub's blocks are placed in front of it
    // (platformPrompt.ts), so the SDK never receives this value on its own
    systemPrompt: string;
    // the injected pieces, sent after the agent's prompt in this order
    context: Array<PromptPart>;
  };

const usd = (micros: number): number => micros / 1_000_000;

export interface TurnResult {
  blocks: Array<TurnBlock>;
  // the run's last result; each result of the run has usage rows under its own uuid
  resultUuid: string;
  // a cancelled turn is not an error; any errored result of the run makes it one
  isError: boolean;
  // why the run ended in error, classified from its errored result (runError.ts); null when
  // isError is false
  failure: RunFailure | null;
  // true when the turn was stopped by cancel() (or by a client that went away)
  cancelled: boolean;
  // the SDK's reason for ending the turn (the errored result's, else the last's); null when none
  terminalReason: string | null;
  turnUsd: number;
  totalUsd: number;
  // what the run spent, its results together, as their usage rows record it (zero: no usage)
  tokens: TurnTokens;
  // the run's wall-clock time: its results' duration_ms added up, so it pairs with the tokens
  durationMs: number;
  // null when the turn ended before any API call, so there is no reading
  contextUsed: number | null;
  contextMax: number;
  // send() messages the model never received; the caller starts a new turn with them
  undelivered: Array<{ id: string; text: Message }>;
  // a turn stopped before its spawn only (stopBeforeSpawn.ts): its first message, never received
  unopened?: { id: string; prompt: TurnPrompt; carried: Array<string> };
  // the pieces of the system prompt that were sent, each with its owner, for the caller to persist
  systemPrompt: Array<PromptPart>;
  // the hub's stall watchdog stopped the turn (runWatch.ts); cancelled is then true too
  stalled: boolean;
  // the context nudge setting the run read when it started; 0 is off. With contextUsed it tells a
  // report whether the session's context is large (sessions/reports.ts)
  contextNudgeTokens: number;
  // the hub's context nudge reached the model in this run (the model began it): the run's closing
  // reply is then likely the checklist it asked for, not the answer to the task
  contextNudged: boolean;
}

// Inside a turn events are emitted without their session id; createSafeEmit stamps it on.
type Emit = (event: SessionEventBody) => void;

export interface ExecuteExtras {
  // receives every event with its sessionId
  emit: (event: SessionEvent) => void;
  settings?: Partial<ProjectSettings>;
  // ids of send() messages an earlier turn left undelivered and this turn's first message carries;
  // each is reported delivered (messageDelivered) once, when the model starts that first message
  carried?: Array<string>;
  // the id the run is recorded under (sessions/runLog.ts), which its request rows carry too;
  // absent, the run mints its own
  runId?: string;
  // the id the turn's first message is stamped with; absent, the turn mints one. The hub mints it
  // so it can tell the sender (the `sent` reply) before the turn starts
  openingId?: UUID;
  // asked before a nudge is pushed; true when the hub held it instead (sessions/turns.ts holdNudge)
  holdNudge?: (message: string) => boolean;
}

export type { Message, TurnPrompt } from './turnInput';

/*
 * A turn in flight. send folds a message into the running turn and returns the id that the
 * messageDelivered event echoes (the caller's when it gives one), or null once the turn has ended
 * (nothing was sent). cancel stops the turn; it is idempotent, and the turn still ends with a
 * result, recorded as usage and reported as turnEnd with cancelled true. done resolves with the
 * turn's result and rejects when the turn fails, after an error event has gone out.
 */
export interface Turn {
  send: (message: Message, id?: UUID) => string | null;
  cancel: () => void;
  // how many pushed messages the model has not started on yet (what a cancel would drop); a turn
  // that cannot say (a test's stand-in) has none
  pending?: () => number;
  // every thinking or answer block of the turn so far that has sent text, oldest first, as
  // blockSnapshot events for `sessionId`, scrubbed as the live events are; empty when the stream
  // has not started or has sent no text. A turn that cannot say (a test's stand-in) has none.
  // O(length of the turn's text).
  blockSnapshots?: () => Array<SessionEvent>;
  done: Promise<TurnResult>;
}

const STALLED_MESSAGE =
  'The run stalled: nothing arrived from the agent while no tool call was running, so the hub stopped it.';

/*
 * Wraps the caller's emit so a throwing one (the client went away) cannot abort the turn. The
 * first throw is swallowed, onGone runs once so the agent stops spending, and later events are
 * dropped. The turn still runs to its result, so its usage is recorded. Every event leaves with
 * the session's id stamped on it, and with the user's secret values scrubbed from it (the
 * redactor the turn loaded as it started, none before then).
 */
const createSafeEmit = (
  emit: ExecuteExtras['emit'],
  sessionId: string,
  onGone: () => void,
  redactor: () => Redactor,
): Emit => {
  let gone = false;
  return (event) => {
    if (gone) return;
    try {
      emit({ ...redactor().value(event), sessionId });
    } catch {
      gone = true;
      onGone();
    }
  };
};

// A nudge the hub pushed into a turn: its kind and its text as the client shows it.
interface HubNudge {
  kind: 'run' | 'context';
  text: string;
}

// Everything the stream loop needs to know about one running turn.
interface TurnRun {
  session: LiveSession;
  runId: string;
  max: number;
  emit: Emit;
  stream: BlockStream;
  context: ContextTracker;
  control: TurnControl;
  // pushed messages the model has not started on yet, id to message
  pending: Map<string, Message>;
  // the system prompt pieces this turn was started with
  systemPrompt: Array<PromptPart>;
  // what the stream shows about the models, for the turnNotice (turnNotice.ts)
  models: ModelWatch;
  // the run's API requests and the cache-miss detector (requestLog.ts)
  requests: RequestLog;
  // the turn's first message and the earlier messages it carries; null once it has started
  opening: { id: string; carried: Array<string> } | null;
  // the nudges and the stall watchdog (runWatch.ts)
  watch: RunWatch;
  // the turn's toolUse and toolResult events (toolEvents.ts)
  tools: ToolTracker;
  // the nudges the hub pushed into the turn, by id: never reported delivered, never carried on; a
  // nudge's own event goes out when the model begins it
  hubSent: Map<string, HubNudge>;
  // whether the stall watchdog stopped the turn
  stalled: () => boolean;
  // the kinds of nudge the model has begun in this turn (a nudge pushed but not begun is not here)
  nudgesTaken: Set<HubNudge['kind']>;
  // the context nudge setting the turn started with
  contextNudgeTokens: number;
  // ends the CLI's input; the CLI then finishes what it already holds and exits
  closeInput: () => void;
  // whether the turn's abort controller has fired (the cancel backstop or a stall kill)
  aborted: () => boolean;
  // records a result of the turn's process as its own share (usage.ts trackUsage)
  record: UsageTracker['record'];
  // the user's secret values scrubbed from a text that was never streamed
  scrub: (text: string) => string;
  // told when the model begins a nudge of the hub's, once per nudge
  nudgeBegun: (kind: HubNudge['kind']) => void;
}

/*
 * The model began a pushed message: it is part of the turn now, so it is no longer pending. When the
 * message is the turn's first, the turn can now be interrupted (TurnControl.arm), and the messages
 * it carries from an earlier turn that never delivered them are reported, under the ids that turn
 * gave them, then the first message itself, under its opening id. A nudge the hub pushed is no message of the caller's: its own nudge event goes out
 * instead. Only a lifecycle frame of this turn counts: an interrupted turn's stream is read to its
 * result and no further (readStream), so a message the CLI starts after the stop is never reported
 * by the turn that was stopped.
 */
const trackDelivery = (c: CommandLifecycle, run: TurnRun): void => {
  if (c.state !== 'started') return;
  const nudge = run.hubSent.get(c.command_uuid);
  if (nudge !== undefined) {
    run.hubSent.delete(c.command_uuid);
    run.nudgesTaken.add(nudge.kind);
    run.nudgeBegun(nudge.kind);
    run.emit({ type: 'nudge', ...nudge });
    return;
  }
  if (run.pending.delete(c.command_uuid)) {
    run.emit({ type: 'messageDelivered', id: c.command_uuid });
  } else if (run.opening?.id === c.command_uuid) {
    for (const id of run.opening.carried) run.emit({ type: 'messageDelivered', id });
    run.emit({ type: 'messageDelivered', id: run.opening.id });
    run.opening = null;
    run.control.arm();
  }
};

// Stores the turn's context, then emits the final context and cost (the usage is recorded already,
// by noteResult). turnEnd is the caller's to emit, so the turn's terminal event stays in one place.
const finishTurn = async (
  { first: m, last, errored, cancelled, turnMicros, totalMicros, tokens, durationMs }: Outcome,
  run: TurnRun,
  undelivered: TurnResult['undelivered'],
): Promise<TurnResult> => {
  const { session, max, emit } = run;
  run.stream.close();
  const used = run.context.used();
  if (used === null) {
    // An error before any API call leaves no reading; the session keeps its previous one.
    // Still bump updatedAt, which doubles as last-active.
    await Session.update({ updatedAt: new Date() }, { where: { id: session.id } });
  } else {
    await Session.update(
      { contextTokens: used, contextWindow: max },
      { where: { id: session.id } },
    );
    emit(contextEvent(used, max));
  }
  emit({ type: 'cost', turnUsd: usd(turnMicros), totalUsd: usd(totalMicros) });
  const notice = run.models.noticeFor(m);
  if (notice !== null) {
    // model names and the session id only, never message text
    console.warn(
      `Session ${session.id}: ${notice.kind}, requested ${notice.requestedModel ?? 'unknown'}, actual ${notice.actualModel ?? 'unknown'}`,
    );
    emit(notice);
  }
  const missNotice = await run.requests.finish();
  if (missNotice !== null) {
    // numbers and ids only, never message text
    console.warn(`Session ${session.id}: cacheMiss. ${missNotice.message}`);
    emit(missNotice);
  }
  // a stall the turn wound down from on its own; one it finished before the stop landed is no stall
  const stalled = run.stalled() && cancelled;
  if (stalled) emit(stallNotice());
  const failed = !cancelled && errored !== null;
  if (failed) {
    // The agent's own error text is kept here and nowhere else (see the catch in startTurn).
    console.error(`Session ${session.id}: run ${run.runId} ended with an error result`, {
      subtype: errored.subtype,
      terminalReason: errored.terminal_reason,
      errors: errored.subtype === 'success' ? errored.result : errored.errors,
      apiErrorStatus: errored.subtype === 'success' ? errored.api_error_status : undefined,
    });
  }
  return {
    blocks: run.stream.blocks,
    resultUuid: last.uuid,
    isError: failed,
    failure: failed ? classifyRunError({ result: errored }) : null,
    cancelled,
    terminalReason: (cancelled ? last : (errored ?? last)).terminal_reason ?? null,
    turnUsd: usd(turnMicros),
    totalUsd: usd(totalMicros),
    tokens,
    durationMs,
    contextUsed: used,
    contextMax: max,
    undelivered,
    systemPrompt: run.systemPrompt,
    stalled,
    contextNudgeTokens: run.contextNudgeTokens,
    contextNudged: run.nudgesTaken.has('context'),
  };
};

/*
 * Reads the agent's stream until its result. A message pushed in the turn's last moments is already
 * in the CLI's hands at the result, and the CLI runs it as its own turn right after; calling it
 * undelivered then sends it again and the model answers it twice. So a result with messages
 * pending (not cancelled) ends the CLI's input and the turn goes on as a live one, the drain: Stop
 * interrupts it, the run watchdog sees its frames, the session stays running, and a send() meanwhile
 * is kept pending (the input is closed) to be carried to the next turn. A message the CLI starts
 * in the drain is delivered; one it never starts is undelivered. The drain's events are not
 * streamed (the transcript holds it), but its answer, the last assistant text before each of its
 * results, is added to the turn's blocks marked `drained`, so the run's reply carries it. Every result of the run, the drain's too, is recorded as usage
 * in order (noteResult) and counts toward the outcome (runOutcome.ts).
 */
const readStream = async (response: Query, run: TurnRun): Promise<TurnResult> => {
  const results: { outcome: Outcome | null } = { outcome: null };
  // the one place a result is taken in, the drain's too: recorded as usage, then added up
  const noteResult = async (m: SDKResultMessage): Promise<void> => {
    const spent = await run.record(m, run.session);
    results.outcome = addResult(results.outcome, m, spent);
  };
  const taken: { list: TurnResult['undelivered'] | null } = { list: null };
  // The turn is over: finished and its pending taken with no await between, so a send() that races
  // gets null. Called before a break, whose iterator return() awaits.
  const settle = (): void => {
    run.control.finish();
    taken.list ??= [...run.pending].map(([id, text]) => ({ id, text }));
    run.pending.clear();
  };
  let draining = false;
  // the main loop's latest assistant text in the drain, which the drain's next result closes
  let drainText = '';
  try {
    for await (const m of response) {
      run.watch.note(m);
      if (isCommandLifecycle(m)) {
        trackDelivery(m, run);
        continue;
      }
      if (m.type === 'result') {
        if (draining && drainText.trim() !== '') {
          // the drain's frames are not streamed, so its answer joins the turn's blocks here
          run.stream.blocks.push({ kind: 'answer', text: run.scrub(drainText), drained: true });
        }
        drainText = '';
        await noteResult(m);
        if (run.pending.size === 0 || results.outcome?.cancelled === true) {
          settle();
          break;
        }
        draining = true;
        run.closeInput();
        continue;
      }
      // the drain's other frames are the transcript's
      if (draining) {
        if (m.type === 'assistant' && m.parent_tool_use_id === null) {
          const text = m.message.content
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join('');
          if (text.trim() !== '') drainText = text;
        }
        continue;
      }
      // the plan's usage windows, reported on every request of a subscription run (planLimits.ts)
      if (m.type === 'rate_limit_event') {
        notePlanLimits(run.session.accountId, m.rate_limit_info);
        continue;
      }
      run.models.note(m);
      run.requests.note(m);
      run.tools.note(m);
      // only raw API stream events from the main loop carry live deltas and usage
      if (m.type !== 'stream_event' || m.parent_tool_use_id !== null) continue;
      run.context.handle(m.event);
      run.requests.handle(m.event);
      const used = run.context.used();
      if (used !== null) run.watch.context(used);
      run.stream.handle(m.event);
    }
  } catch (error) {
    // past the result only an abort is expected to end the read; any other error is logged
    if (results.outcome === null) throw error;
    if (!run.aborted()) console.error(`Session ${run.session.id}: read after result failed`, error);
  }
  const { outcome } = results;
  if (outcome === null) {
    throw new TurnError('The query ended without a result message', { kind: 'no_result' });
  }
  settle();
  // a drain the abort cut off ends with no result of its own, and was still stopped
  const cancelled = outcome.cancelled || (draining && run.aborted());
  return finishTurn({ ...outcome, cancelled }, run, taken.list ?? []);
};

// Hands the prompt channel to the spawned subprocess. If that throws, the subprocess has no
// query to close it, so it is closed here.
const openQuery = (warmup: WarmQuery, input: TurnInput): Query => {
  try {
    return warmup.query(input.iterable);
  } catch (e) {
    warmup.close();
    throw e;
  }
};

// Reads the query to its result, then releases the subprocess: also when a write throws.
const consume = async (response: Query, run: TurnRun): Promise<TurnResult> => {
  try {
    run.control.attach(response);
    return await readStream(response, run);
  } finally {
    response.close();
  }
};

/*
 * Starts one turn of a session and returns at once with its handle. emit is where a websocket
 * send goes: thinking and answer deltas as they stream, each tagged with the block it belongs to,
 * a toolUse and a toolResult for each tool call of the main conversation (toolEvents.ts),
 * a context event after every API call, a messageDelivered for each send() the model picks up (and
 * for each carried message once the first message starts, see ExecuteExtras.carried, then for the
 * first message itself; a send() the CLI starts only after the turn's result is reported too, and
 * the turn ends once the CLI has finished it, see readStream),
 * then context, cost, a turnNotice when the CLI stopped a request with its safety classifier or
 * the turn ran on another model than asked for (turnNotice.ts), one when a request missed the
 * prompt cache with nothing to explain it (cacheMiss.ts), and turnEnd once the run's results (the
 * turn's own and a late turn the CLI ran after it) are stored, each as its own usage rows, with
 * cost and tokens their sum. Every API request of the turn is recorded as it ends (requestLog.ts).
 * The session row is created first (the transcript, usage and request rows reference it); then the
 * project's services are started and leased until the turn ends (turnAccess.ts turnServices), and
 * its toolchains held until it ends and installed (toolchains/launch.ts), their block in the system
 * prompt (toolchains/prompt.ts).
 *
 * While it runs, the hub's run watch (runWatch.ts, with the hub settings read at its start) may
 * push a nudge into it, which is the hub's message and never reported as a delivered one (the
 * nudge event goes out when the model begins it), and stops it
 * through cancel() when it stalls: a turnNotice of kind stalled then goes out before turnEnd, or,
 * when the stalled agent had to be killed, before an error, and done rejects with a TurnError of kind stall.
 *
 * Every turn ends with exactly one terminal event, turnEnd or error. A failure emits error, with
 * a message that is safe to show, and rejects done. A throwing emit means the client is gone: the
 * turn is cancelled and still runs to its result, so usage is recorded and done resolves.
 */
export const startTurn = (
  prompt: TurnPrompt,
  session: SessionRef,
  options: RunOptions,
  {
    emit: rawEmit,
    settings = {},
    carried = [],
    runId = crypto.randomUUID(),
    openingId: givenOpeningId,
    holdNudge,
  }: ExecuteExtras,
): Turn => {
  const input = createTurnInput();
  const abort = new AbortController();
  const control = createTurnControl(abort);
  // the user's secret values as this turn loads them (run below); nothing is scrubbed before
  let redactor: Redactor = NO_REDACTION;
  const emit = createSafeEmit(rawEmit, session.id, control.cancel, () => redactor);
  const pending = new Map<string, Message>();
  const { context, remoteMcp = [], ...agentOptions } = options;
  const system = composeSystemPrompt(options.systemPrompt, context);
  // what the SDK receives: the composed text replaces the agent's raw prompt
  const sdkOptions = { ...agentOptions, systemPrompt: system.text };
  const stamped = pushStamper(session.id, (image) => {
    emit({ type: 'imageAdded', image });
  });
  const openingId = stamped(input.push(prompt, undefined, givenOpeningId), prompt);
  // the nudges go in like a send(), but are the hub's: never reported, never carried on
  const hubSent = new Map<string, HubNudge>();
  // the CLI's input ended at a result with messages pending (readStream): nothing reaches it now
  let inputClosed = false;
  const closeInput = (): void => {
    inputClosed = true;
    input.close();
  };
  let stalled = false;
  // the write that records this run's context nudge, awaited before the run ends so the next run
  // of the session reads it
  let marking: Promise<void> = Promise.resolve();
  const watchActions: RunWatchActions = {
    nudge: (kind) => {
      const message = kind === 'run' ? RUN_NUDGE_MESSAGE : CONTEXT_NUDGE_MESSAGE;
      if (control.isFinished() || inputClosed) return;
      const held = holdNudge?.(message) === true;
      // A held nudge (a paused session) reaches the model in the resumed run's first message, so it
      // counts as sent: the resumed run, which starts over the threshold, must not ask again. A
      // pushed one counts only once the model begins it (nudgeBegun below): a run that ends first
      // never read it, and the session's next run must ask again.
      if (held && kind === 'context') marking = markContextNudged(session.id);
      if (held) return;
      const text = kind === 'run' ? RUN_NUDGE_TEXT : CONTEXT_NUDGE_TEXT;
      hubSent.set(input.push(message, 'next'), { kind, text });
      console.log(`Session ${session.id}: ${kind} nudge sent`);
    },
    stall: () => {
      if (control.isFinished()) return;
      stalled = true;
      console.warn(`Session ${session.id}: stalled, stopping the run`);
      control.cancel();
    },
  };
  let watch: RunWatch | null = null;
  let requests: RequestLog | null = null;

  // the turn's thinking and answer blocks, once the stream starts; closed on a failure too, so the
  // tail its redaction holds back still reaches the live view
  let stream: BlockStream | null = null;
  // the project's services and toolchains, and the turn's leases and holds on them, released in the
  // finally below
  let services: TurnServices = NO_SERVICES;
  let toolchains: LaunchToolchains = NO_TOOLCHAINS;
  // the remote MCP servers connected for this turn, closed in the finally below
  let remoteServers: TurnMcpServers | null = null;
  const run = async (): Promise<TurnResult> => {
    let turnEndSent = false;
    try {
      // Resolved before anything is spawned or written: an unknown model fails here, not
      // mid-stream.
      const max = contextWindow(modelFamily(options.model));
      // The account, the scrubbing set, the project's secrets and its services are read for this
      // turn alone, so a pin, a project's account, a secret or an attachment changed since the last
      // turn applies from here on.
      const [limits, account, loaded] = await Promise.all([
        hubSettings(),
        turnAccount(session),
        turnRedaction(session.userId),
      ]);
      ({ redactor } = loaded);
      const live: LiveSession = { ...session, accountId: account.accountId };
      const row = await claimSession(live);
      // waits for the project's instances; a Stop meanwhile ends the turn, its messages handed back
      // a read-only launch (a shared folder, a consultant) gets no writable toolchain cache
      const ids = {
        userId: session.userId,
        sessionId: session.id,
        projectId: row.projectId,
        writable: options.readOnlyProject !== true,
      };
      const project = await projectOrStopped(ids, loaded, control.signal);
      const unspent = { control, pending, opening: { id: openingId, prompt, carried } };
      if (project === null) return stoppedBeforeSpawn(emit, { max, system, limits }, unspent);
      ({ services, toolchains, redactor } = project);
      // the agent's remote MCP servers, connected from here (a failed one is told to the agent below)
      remoteServers = await connectTurnServers(remoteMcp, abort.signal);
      // the toolchains' block, laid out for the HOME the agent gets (cliEnv, as confine.ts reads it)
      const launched = composeSystemPrompt(
        options.systemPrompt,
        context,
        launchBlocks({
          toolchains: toolchainsBlock(toolchains, cliEnv()['HOME'] ?? ''),
          tools: options.tools,
          mcpFailures: remoteServers.failures,
        }),
      );
      // the run's clocks start here, the CLI's start-up included (runWatch.ts)
      watch = createRunWatch(
        {
          runNudgeMs: limits.runNudgeSeconds * 1000,
          contextNudgeTokens: limits.contextNudgeTokens,
          contextNudged: row.contextNudgedAt !== null,
          stallMs: limits.stallSeconds * 1000,
        },
        watchActions,
      );
      requests = createRequestLog({
        sessionId: session.id,
        runId,
        thresholdTokens: limits.cacheMissTokens,
      });
      const tracked = trackUsage(redactingStore(sessionStore, redactor));
      const warmup = await spawnCli(
        session,
        {
          ...sdkOptions,
          systemPrompt: launched.text,
          mcpServers: { ...sdkOptions.mcpServers, ...remoteServers.servers },
          tools: [...sdkOptions.tools, ...remoteServers.toolNames],
        },
        settings,
        {
          abortController: abort,
          store: tracked.store,
          // the hub's PATH and HOME last, so no project secret or service variable replaces them
          access: accessOf(account.token, {
            ...project,
            hub: { ...cliEnv(), ...bashTimeoutEnv(limits) },
          }),
        },
      );
      const response = openQuery(warmup, input);
      stream = createBlockStream(emit, redactor);
      const result = await consume(response, {
        session: live,
        runId,
        max,
        emit,
        stream,
        context: createContextTracker(emit, max),
        control,
        pending,
        systemPrompt: launched.parts,
        models: createModelWatch(),
        requests,
        opening: { id: openingId, carried },
        watch,
        tools: createToolTracker(emit, redactor),
        hubSent,
        nudgesTaken: new Set(),
        contextNudgeTokens: limits.contextNudgeTokens,
        stalled: () => stalled,
        closeInput,
        aborted: () => abort.signal.aborted,
        record: tracked.record,
        scrub: (text) => redactor.text(text),
        nudgeBegun: (kind) => {
          if (kind === 'context') marking = markContextNudged(session.id);
        },
      });
      emit({
        type: 'turnEnd',
        resultUuid: result.resultUuid,
        isError: result.isError,
        cancelled: result.cancelled,
        terminalReason: result.terminalReason,
        undelivered: result.undelivered.map(({ id }) => id),
        durationMs: result.durationMs,
        // everything the model read: uncached, cache-read and cache-written input alike
        inputTokens: result.tokens.input + result.tokens.cacheRead + result.tokens.cacheWrite,
        outputTokens: result.tokens.output,
      });
      turnEndSent = true;
      return result;
    } catch (e) {
      // The one place the real error is kept: it can carry SQL and file paths, so it goes to the log
      // and never to a client or an agent, which read the classified detail instead (runError.ts).
      console.error(`Session ${session.id}: run ${runId} failed`, e);
      // a block the failure cut off sends what its redaction held, before the terminal event
      if (!turnEndSent) stream?.close();
      // a stalled turn that had to be killed ends here, with no result
      if (stalled && !turnEndSent) {
        emit(stallNotice());
        emit({ type: 'error', message: STALLED_MESSAGE });
        throw new TurnError(STALLED_MESSAGE, { cause: e, kind: 'stall' });
      }
      if (!turnEndSent) emit({ type: 'error', message: classifyRunError({ thrown: e }).detail });
      throw e;
    } finally {
      watch?.stop();
      // a run that ended without its result still records the requests it made
      requests?.finish().catch(() => undefined);
      control.finish();
      input.close();
      // the services' leases and the toolchains' holds end with the turn, however it ended (neither
      // release throws)
      services.release();
      toolchains.release();
      await remoteServers?.close();
      // the run's end is reported once the next run can read that its context nudge went
      await marking;
    }
  };

  const send = (message: Message, given?: UUID): string | null => {
    if (control.isFinished()) return null;
    const pushed = promptOf(message);
    const id = stamped(input.push(pushed, 'next', given), pushed);
    pending.set(id, message);
    return id;
  };

  const blockSnapshots = (): Array<SessionEvent> =>
    (stream?.snapshot() ?? []).map((block) => ({
      ...redactor.value({ type: 'blockSnapshot' as const, ...block }),
      sessionId: session.id,
    }));

  return {
    send,
    cancel: control.cancel,
    pending: () => pending.size,
    blockSnapshots,
    done: run(),
  };
};
