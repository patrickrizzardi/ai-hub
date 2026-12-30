import type { UUID } from 'node:crypto';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { NO_REDACTION } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
import { hubSettings } from '../settings/hubSettings';
import { nudgeContent } from '../sessions/nudgeContent';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { composeSystemPrompt, launchBlocks } from './platformPrompt';
import type { PromptPart } from './platformPrompt';
import { claimSession, markContextNudged } from './sessionRow';
import { sessionStore } from './sessionStore';
import { spawnCli } from './spawnCli';
import { createBlockStream } from './blockStream';
import { createDrainReply } from './drainReply';
import type { BlockStream } from './blockStream';
import { bashTimeoutEnv } from './bashTimeout';
import { cliEnv } from './settings';
import { accessOf, NO_SERVICES, redactingStore, turnAccount, turnRedaction } from './turnAccess';
import { NO_TOOLCHAINS } from '../toolchains/launch';
import type { LaunchToolchains } from '../toolchains/launch';
import type { ProjectCacheLaunch } from '../sandbox/projectCache';
import { projectOrStopped, stoppedBeforeSpawn } from './stopBeforeSpawn';
import { connectTurnServers } from '../mcp/turnServers';
import type { RemoteMcpRef, TurnMcpServers } from '../mcp/turnServers';
import type { TurnServices } from './turnAccess';
import { createTurnControl } from './turnControl';
import { attachmentEvents, pushStamper } from '../images/send';
import { createTurnInput, promptOf } from './turnInput';
import type { Message, TurnPrompt } from './turnInput';
import { createContextTracker, contextWindowOfModel } from './contextTracker';
import { classifyRunError, TurnError } from './runError';
import { firstContextNudgeTokens } from './contextNudgeLevels';
import { createRunWatch } from './runWatch';
import type { RunWatch, RunWatchActions } from './runWatch';
import { createModelWatch, stallNotice } from './turnNotice';
import { createRequestLog } from './requestLog';
import type { RequestLog } from './requestLog';
import { toolObserverFor } from '../liveWork/ingest';
import { createToolTracker } from './toolEvents';
import type { HubToolSet } from './tools';
import { toolchainsBlock } from '../toolchains/prompt';
import { modelFamily, trackUsage } from './usage';
import { consume, openQuery } from './readTurn';
import type {
  Emit,
  ExecuteExtras,
  HubNudge,
  LiveSession,
  SessionRef,
  Turn,
  TurnResult,
} from './turnTypes';

export type { ExecuteExtras, HubNudge, SessionRef, Turn, TurnResult, TurnRun } from './turnTypes';
export type { Message, TurnPrompt } from './turnInput';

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

// The window the turn starts with: the requested model's, until a call reports the model it ran on
// (contextTracker.ts). An unknown model throws, so a turn fails before it is spawned.
const startingWindow = (requestedModel: string): number => {
  modelFamily(requestedModel);
  return contextWindowOfModel(requestedModel);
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
  const stamped = pushStamper(session.id, attachmentEvents(emit, session.id));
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
    nudge: (nudge) => {
      const { kind } = nudge;
      const { message, text, level } = nudgeContent(nudge);
      if (control.isFinished() || inputClosed) return;
      const held = holdNudge?.(message) === true;
      // A held nudge (a paused session) reaches the model in the resumed run's first message, so it
      // counts as sent: the resumed run, which starts over the threshold, must not ask again. A
      // pushed one counts only once the model begins it (nudgeBegun below): a run that ends first
      // never read it, and the session's next run must ask again.
      if (held && level !== null) marking = markContextNudged(session.id, level);
      if (held) return;
      hubSent.set(input.push(message, 'next'), {
        kind,
        text,
        ...(level === null ? {} : { level }),
      });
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
  let projectCache: ProjectCacheLaunch | null = null;
  // the remote MCP servers connected for this turn, closed in the finally below
  let remoteServers: TurnMcpServers | null = null;
  const run = async (): Promise<TurnResult> => {
    let turnEndSent = false;
    try {
      // Resolved before anything is spawned or written: an unknown model fails here, not
      // mid-stream.
      const max = startingWindow(options.model);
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
      ({ services, toolchains, projectCache, redactor } = project);
      // the agent's remote MCP servers, connected from here (a failed one is told to the agent below)
      remoteServers = await connectTurnServers(remoteMcp, abort.signal);
      // the toolchains' block, laid out for the HOME the agent gets (cliEnv, as confine.ts reads it)
      const launched = composeSystemPrompt(
        options.systemPrompt,
        context,
        launchBlocks({
          toolchains: toolchainsBlock(toolchains, cliEnv()['HOME'] ?? ''),
          tools: options.tools,
          remoteToolLines: remoteServers.toolLines,
          mcpFailures: remoteServers.failures,
        }),
      );
      // the run's clocks start here, the CLI's start-up included (runWatch.ts)
      watch = createRunWatch(
        {
          runNudgeMs: limits.runNudgeSeconds * 1000,
          contextNudgeLevels: limits.contextNudgeLevels,
          contextNudgeEveryTokens: limits.contextNudgeEveryTokens,
          contextNudgedLevel:
            row.contextNudgedLevel ??
            (row.contextNudgedAt === null
              ? null
              : firstContextNudgeTokens(limits.contextNudgeLevels)),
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
        tools: createToolTracker(emit, redactor, Date.now, toolObserverFor(session.id)),
        hubSent,
        nudgesTaken: new Set(),
        contextNudgeTokens: firstContextNudgeTokens(limits.contextNudgeLevels),
        stalled: () => stalled,
        closeInput,
        aborted: () => abort.signal.aborted,
        record: tracked.record,
        drain: createDrainReply(stream.blocks, (text) => redactor.text(text)),
        nudgeBegun: ({ level }) => {
          if (level !== undefined) marking = markContextNudged(session.id, level);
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
      await Promise.all([projectCache?.release(), remoteServers?.close()]);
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
    cancelAsked: control.isCancelRequested,
    pending: () => pending.size,
    blockSnapshots,
    done: run(),
  };
};
