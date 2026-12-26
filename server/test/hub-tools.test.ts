import { TEST_BRIEF_TEXT, withDispatchCard } from './dispatchCard';
import { storeConversationMarker } from './storingTranscript';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { textVersion } from '../modules/library/itemText';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  alwaysOnHubTools,
  codingAgentHubTools,
  hubTools,
  isLineGrantedHubTool,
  isSshToolName,
} from '../../shared/validation/Claude';
import type { ContextBreakdown } from '../../shared/validation/ContextBreakdown';
import type { OrgChartView } from '../../shared/validation/Org';
import type { LibraryChangeEntry } from '../../shared/validation/LibraryChange';
import type { FlowMessage } from '../../shared/validation/Socket';
import { bashIdleHooks } from '../modules/bashIdle/hook';
import { HUB_TOOLS_REQUEST_TOKENS } from '../modules/claude/context/contextConstants';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { DISPATCH_AGENT_DESCRIPTION } from '../modules/claude/tools/dispatchAgent';
import {
  composeSystemPrompt,
  PROMPT_SEPARATOR,
  toolPromptBlocks,
} from '../modules/claude/platformPrompt';
import { RUN_NUDGE_MESSAGE } from '../modules/sessions/hubMessage';
import { TranscriptSchema } from '../../shared/validation/Transcript';
import type { Sender } from '../../shared/validation/Transcript';
import type { SessionMode, SessionView } from '../../shared/validation/Session';
import * as v from 'valibot';
import Session from '../database/models/Session';
import { updateHubSettings } from '../modules/settings/hubSettings';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';
import { textOf as messageText } from '../modules/claude/turnInput';

/*
 * The hub tools (modules/claude/tools/) as an agent uses them: the real app, database, dispatch,
 * turns and reports, with the agent runner replaced by a stub (harness.ts), so no real agent runs.
 * A tool is called the way the CLI calls it, through the handler the run was given, bound to the
 * session that run belongs to. Run with the compose stack up: see the harness header.
 *
 * What the org chart lets a dispatcher reach, the width limit and a seat's own cap are High tier
 * (authorization, and limits on what one user can spend at once); each is one table of its edges.
 * The chart's line rules are their own table (shared/utils/orgChart.test.ts). The rest is one Medium-tier
 * flow per way the hub hands a result back differently: taken by a wait, sent mid-run when the wait
 * ran out, sent as a new run when the dispatcher is idle, taken by a stop. Four tests for the
 * dispatch flow, one over the three a Medium-tier unit gets: the hand-back paths each lose or double
 * a result in their own way. Which hub tools an agent is granted, by its seat's lines or by attaching,
 * is one High-tier table and one test of an attached tool taken off; view_org's read of the chart is
 * one Medium-tier flow with its cross-user negative, and so is the read of the library by
 * read_agent, read_role, read_rule and read_runbook (all four in one). The library write tools (write_agent,
 * write_rule, write_runbook, write_role) are their rows in the grant tests, seven High-tier tests of the change
 * requests they file (what an approval applies, per kind and operation; the approvals refused for
 * what changed since, a role's included; a rejection; the cross-user negative; the proposals refused at once; the cap
 * on pending requests from one agent; which second proposal replaces the first), and one
 * Medium-tier flow of write_rule through to the proposer's message: eight. The delete tools
 * (delete_agent, delete_rule, delete_runbook, delete_role) add one High-tier table, a row per kind,
 * of a delete that only an approval carries out, and rows in the tables above (stale and gone
 * deletes, refused proposals, replacement by operation): nine for the unit, one past the eight a
 * High-tier unit gets, because a delete destroys data the other operations only change and its
 * approve-reject-impact path shares no assertion with a write's. Their migrations are their steps in
 * the migration lane (server/migration-tests/steps/50, 51 and 53). The
 * context breakdown is a separate contract (what the owner is shown).
 * Consulting is one High-tier table of what a consult line reaches and one Medium-tier flow; the
 * consultant's read-only hook is its own table (claude/modeHook.test.ts). Asking the dispatcher is
 * one Medium-tier flow; the question rules are their own table (sessions/questions.test.ts). The
 * back brief is one Medium-tier flow; its brief mode's tool rule is two rows of the hook's table.
 * Who sent each message a reloaded transcript shows is one Medium-tier flow. What a paused session
 * holds and how a resume hands it over is one High-tier flow; the pause's states are a table in
 * sessions.test.ts, and the pause tools' reach is rows of the reach table.
 * A session with no project is one Medium-tier flow (its scratch folder over two runs) and one
 * High-tier table of what it is refused (confinement and the orphan it must not be mistaken for).
 * A hub dispatch with no projectId and a consult from a no-project session are one Medium-tier
 * flow each. What a page following a dispatcher receives of the session it dispatches is one flow,
 * with its cross-user negative. A dispatch that starts its agent in a worktree of its own is one
 * High-tier flow and one table of its refusals (what a child may write, and what a refusal leaves).
 */

interface Run {
  sessionId: string;
  // whether the run continued the session's stored transcript
  resume: boolean;
  prompt: string;
  options: RunOptions;
  // what was sent into the running turn, and the ids send() gave each
  sent: Array<string>;
  sentIds: Array<string>;
  // the id the hub stamped on the run's first message ('' when it gave none)
  openingId: string;
  // the first message's blocks, and the ids of earlier messages it carries
  blocks: Array<string>;
  carried: Array<string>;
  // what the run asks the hub before it pushes a nudge (ExecuteExtras.holdNudge)
  holdNudge: (message: string) => boolean;
  cancelled: boolean;
  finished: boolean;
}

const runs: Array<Run> = [];

// A turn whose newest text starts with `GATE <name>` stays open until release(name), or a cancel.
const gates = new Map<string, () => void>();
const release = (name: string): void => {
  gates.get(name)?.();
};

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? '');

const TOKENS = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };

const stubRunner: typeof startTurn = (
  prompt,
  session,
  options,
  { emit, openingId, carried = [], holdNudge = () => false },
) => {
  const text = newestText(prompt);
  // the turn's first message is reported delivered as it starts, as a real turn reports it; at once
  // here, before the CLI a real turn waits on, which is the soonest a follower could miss it
  if (openingId !== undefined)
    emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
  const run: Run = {
    sessionId: session.id,
    resume: session.resume ?? false,
    prompt: text,
    options,
    sent: [],
    sentIds: [],
    openingId: openingId ?? '',
    blocks: (typeof prompt === 'string' ? [prompt] : prompt).map(messageText),
    carried,
    holdNudge,
    cancelled: false,
    finished: false,
  };
  runs.push(run);
  const ended = Promise.withResolvers<boolean>();
  const gate = /^GATE (\S+)/.exec(text)?.[1];
  if (gate === undefined) ended.resolve(false);
  else gates.set(gate, () => ended.resolve(false));
  const done = (async () => {
    await Bun.sleep(5);
    const cancelled = await ended.promise;
    run.finished = true;
    const reply = `done: ${text}`;
    emit({ type: 'answer', block: 0, text: reply, sessionId: session.id });
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: reply }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: TOKENS,
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return {
    send: (message) => {
      if (run.finished) return null;
      const id = crypto.randomUUID();
      run.sent.push(messageText(message));
      run.sentIds.push(id);
      return id;
    },
    cancel: () => {
      run.cancelled = true;
      ended.resolve(true);
    },
    done,
  };
};

const measuredHubTools: Array<Array<string>> = [];
const countFailure = { message: null as string | null };

let h: Harness;

const ownerApi: Harness['api'] = async (userId, method, path, body) => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(`UPDATE "libraryChanges" SET "held" = false WHERE "userId" = :userId`, {
    replacements: { userId },
  });
  return h.api(userId, method, path, body);
};

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    tokenCounts: {
      prompt: (text) => {
        if (text.startsWith('The conversation of the sessions of your chain')) {
          if (countFailure.message !== null) throw new Error(countFailure.message);
        }
        return text.length;
      },
      hubTools: (descriptions) => {
        measuredHubTools.push(descriptions);
        return 777;
      },
    },
  });
});

afterAll(async () => {
  for (const open of gates.values()) open();
  await h.stop();
});

afterEach(async () => {
  await updateHubSettings({
    maxRunningSessions: null,
    waitTimeoutSeconds: null,
    refuseContextLimitWorkers: null,
    contextNudgeLevels: null,
  });
  const open = [...ownerSockets.values()];
  ownerSockets.clear();
  await Promise.all(open.map(async (socket) => socket.close()));
});

const HUB_TOOLS = [
  'mcp__hub__agent_status',
  'mcp__hub__dispatch_agent',
  'mcp__hub__kill_agent',
  'mcp__hub__stop_agent',
  'mcp__hub__wait_for_agents',
];

const agentBody = (name: string, tools: Array<string>, projectIds: Array<number>) => ({
  name,
  definition: `You are ${name}.`,
  defaultModel: 'haiku',
  defaultEffort: 'low',
  tools,
  ruleIds: [],
  runbookIds: [],
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  projectIds,
});

// Polls the stub's own state, never a timer standing in for it.
const until = async <T>(find: () => T | undefined): Promise<T> => {
  for (;;) {
    const found = find();
    if (found !== undefined) return found;
    await Bun.sleep(2);
  }
};

// The dispatcher's session view says "waiting" once its wait has registered on every session it
// waits on (waitRun.ts), which is when releasing the children can no longer beat the wait to the
// result.
const untilWaiting = async (userId: number, sessionId: string): Promise<void> => {
  for (;;) {
    const view = await h.api(userId, 'GET', `/api/v1/sessions/${sessionId}`);
    if (view.json.state === 'waiting') return;
    await Bun.sleep(2);
  }
};

interface World {
  user: number;
  alpha: number;
  beta: number;
  worker: number;
  manager: number;
  workerSeat: number;
  managerSeat: number;
}

// Places the agent in the user's org chart and returns the seat's id.
const seat = async (user: number, agentId: number, maxRunning: number | null = null) =>
  h.newSeat(user, agentId, maxRunning);

// Draws a line in the user's org chart and returns its id.
const line = async (user: number, fromSeatId: number, toSeatId: number, kind = 'delegate') =>
  h.newLine(user, fromSeatId, toSeatId, kind === 'consult' ? 'consult' : 'delegate');

/*
 * A user with an account, two projects, a worker on both and a manager with the hub tools on alpha,
 * and an org chart where the manager's seat delegates to the worker's. Seeded by inserts: the
 * endpoints behind them are not what these tests are about.
 */
const setUp = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const [alpha, beta] = await Promise.all([
    h.newProject(user, 'alpha'),
    h.newProject(user, 'beta'),
  ]);
  const [worker, manager] = await Promise.all([
    h.newAgent(user, { name: 'Worker', tools: ['Read'], projectIds: [alpha, beta] }),
    h.newAgent(user, { name: 'Manager', tools: ['Read', ...HUB_TOOLS], projectIds: [alpha] }),
  ]);
  const [workerSeat, managerSeat] = await Promise.all([seat(user, worker), seat(user, manager)]);
  await line(user, managerSeat, workerSeat);
  return { user, alpha, beta, worker, manager, workerSeat, managerSeat };
};

// A further agent of the user's, on both projects.
const extraAgent = async (w: World, name: string, tools: Array<string>): Promise<number> =>
  h.newAgent(w.user, { name, tools, projectIds: [w.alpha, w.beta] });

// The owner's socket of a test that reads what the hub pushes to the owner, closed after the test.
// Not kept for the file: the hub refuses a socket past its per-address limit (429).
const ownerSockets = new Map<number, SocketClient>();

// Opens the user's owner socket for the test; startOwn then starts sessions over it.
const ownerSocket = async (user: number): Promise<SocketClient> => {
  const socket = ownerSockets.get(user) ?? h.connect(user);
  ownerSockets.set(user, socket);
  await socket.opened;
  return socket;
};

/*
 * Starts a session of the agent as the owner's own, with this text, and returns its first run: over
 * the user's owner socket when the test opened one (ownerSocket), else by the dispatch a socket's
 * send makes, its events published to the session's channel as for a run the hub starts itself. A
 * test that reads no push opens no owner socket, so the hub reads no pushed row for a client that is
 * not there.
 */
const startOwn = async (
  user: number,
  agentId: number,
  projectId: number,
  text: string,
): Promise<Run> => {
  const socket = ownerSockets.get(user);
  if (socket === undefined) {
    const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
    await dispatch({ userId: user, agentId, projectId, text, attach: hubAttachOf });
  } else {
    socket.send({ type: 'send', agentId, projectId, text });
  }
  return until(() => runs.find((candidate) => candidate.prompt === text));
};

type Call = (
  tool: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<ToolText>;

// Calls the run's hub tools as its CLI would.
const toolsOf =
  (run: Run): Call =>
  async (tool, input, signal = new AbortController().signal) => {
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(await withDispatchCard(tool, input), { signal })) as ToolText;
  };

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

/*
 * The flows (shared/validation/Socket.ts) the owner's socket received, as [from, to, line, what],
 * once at least `count` have come and one more round trip has passed, so a duplicate sent close
 * behind them is counted too.
 */
const flowsOn = async (
  user: number,
  socket: SocketClient,
  count: number,
): Promise<Array<Array<string>>> => {
  const received = (): Array<Array<string>> =>
    socket.received
      .filter((m: { type: string }) => m.type === 'flow')
      .map((m: FlowMessage) => [m.fromSessionId, m.toSessionId, m.line, m.what]);
  await until(() => (received().length >= count ? true : undefined));
  await h.api(user, 'GET', '/api/v1/health');
  return received();
};

const workRunPreToolUse = (entries: Array<{ matcher?: string | undefined }> | undefined) => ({
  idleGuard: entries?.[0],
  matchers: entries?.map((entry) => entry.matcher),
});

const WORK_RUN_PRE_TOOL_USE = {
  idleGuard: bashIdleHooks().PreToolUse?.[0],
  matchers: ['Bash', 'Bash'],
};

const dispatched = (result: ToolText): string => {
  const match = /^sessionId: (\S+)$/.exec(textOf(result));
  if (match?.[1] === undefined) throw new Error(`not dispatched: ${textOf(result)}`);
  return match[1];
};

describe('what the org chart lets a dispatcher reach', () => {
  // High tier (authorization). Bug caught, one row each: a dispatch of a definition its seat has no
  // delegate line to (another user's agent included), with no list of the ones it may dispatch; a
  // grandchild addressed (sent to, killed, stopped, paused) past its own dispatcher; a session the user started (a sibling) reached
  // because its definition is on the line; another user's, a missing or a malformed session told
  // apart from each other; a send or wait into itself or its dispatcher not refused with the
  // deadlock reason; a removed line still reaching what was dispatched along it; a session whose
  // seat lost its lines, or the seat itself, after it started still dispatching with the tools it
  // was granted at the start; pause_agent or resume_agent reaching a session stop_agent cannot, or
  // refused for the child it can; a session the owner handed to the caller reached any differently
  // from one it dispatched.
  test('reaches only what its own delegate lines point at, and what it dispatched along them', async () => {
    const [w, other] = await Promise.all([setUp(), setUp()]);
    const lead = await extraAgent(w, 'Lead', ['Read', ...HUB_TOOLS]);
    const tester = await extraAgent(w, 'Tester', ['Read']);
    const leadSeat = await seat(w.user, lead);
    // the lower line first: a seat with a leader cannot take on a seat with none (the level rule)
    await line(w.user, leadSeat, await seat(w.user, tester));
    const leadLine = await line(w.user, w.managerSeat, leadSeat);

    const [manager, sibling, foreign] = await Promise.all([
      startOwn(w.user, w.manager, w.alpha, 'GATE reach-m manage'),
      startOwn(w.user, w.worker, w.alpha, 'GATE reach-s alone'),
      startOwn(other.user, other.worker, other.alpha, 'GATE reach-f theirs'),
    ]);
    const call = toolsOf(manager);

    const leadSession = dispatched(
      await call('dispatch_agent', { agentId: lead, projectId: w.alpha, text: 'GATE reach-l' }),
    );
    const leadRun = await until(() => runs.find((run) => run.sessionId === leadSession));
    const leadCall = toolsOf(leadRun);
    const grandchild = dispatched(
      await leadCall('dispatch_agent', {
        agentId: tester,
        projectId: w.beta,
        text: 'GATE reach-g',
      }),
    );
    // direct reach: the manager sees the lead it dispatched, the lead its tester
    expect(textOf(await call('agent_status', { sessionIds: [leadSession] }))).toContain('running');
    expect(textOf(await leadCall('agent_status', {}))).toContain(grandchild);
    // and may pause and resume it
    expect(textOf(await call('pause_agent', { sessionId: leadSession }))).toStartWith(
      `Session ${leadSession}: pausing.`,
    );
    expect(textOf(await call('agent_status', { sessionIds: [leadSession] }))).toContain(
      ', pausing: it holds once its running tool call ends',
    );
    // the pause went down to the tester, which the resume wakes with it
    expect(textOf(await call('resume_agent', { sessionId: leadSession }))).toBe(
      `Session ${leadSession}: resumed; no message was waiting for it.\nAlso resumed, below it:\n- ${grandchild}: resumed; no message was waiting.`,
    );

    for (const target of [
      grandchild,
      sibling.sessionId,
      foreign.sessionId,
      crypto.randomUUID(),
      'not-a-uuid',
    ]) {
      const sends = await call('dispatch_agent', { sessionId: target, text: 'hi' });
      expect([target, textOf(sends)]).toEqual([target, 'Dispatch refused: No such session']);
      for (const [tool, input] of [
        ['wait_for_agents', { sessionIds: [target] }],
        ['agent_status', { sessionIds: [target] }],
        ['kill_agent', { sessionId: target }],
        ['stop_agent', { sessionId: target }],
        ['pause_agent', { sessionId: target }],
        ['resume_agent', { sessionId: target }],
      ] as const) {
        // sight and observation reach the grandchild (its own test, 'a session below…'); no more
        if (target === grandchild && (tool === 'wait_for_agents' || tool === 'agent_status')) {
          continue;
        }
        const answer = await call(tool, input);
        expect([
          target,
          tool,
          answer.isError,
          textOf(answer).endsWith(': No such session'),
        ]).toEqual([target, tool, true, true]);
      }
    }

    // handed over by its owner (sessions/handover.ts), the sibling is reached like the lead
    const handed = await h.api(w.user, 'POST', `/api/v1/sessions/${sibling.sessionId}/handover`, {
      toSessionId: manager.sessionId,
      note: 'Yours now.',
    });
    expect(handed.status).toBe(200);
    expect(textOf(await call('agent_status', { sessionIds: [sibling.sessionId] }))).toContain(
      'running',
    );
    expect(textOf(await call('pause_agent', { sessionId: sibling.sessionId }))).toStartWith(
      `Session ${sibling.sessionId}: pausing.`,
    );
    expect(textOf(await call('resume_agent', { sessionId: sibling.sessionId }))).toBe(
      `Session ${sibling.sessionId}: resumed; no message was waiting for it.`,
    );

    const notOnLine = await call('dispatch_agent', {
      agentId: tester,
      projectId: w.alpha,
      text: 'hi',
    });
    expect(textOf(notOnLine)).toBe(
      `Dispatch refused: agent ${tester} is not one you may dispatch. Your seat's delegate lines reach: Lead (agentId ${lead}), Worker (agentId ${w.worker}).`,
    );
    const foreignAgent = await call('dispatch_agent', {
      agentId: other.worker,
      projectId: other.alpha,
      text: 'hi',
    });
    expect(textOf(foreignAgent)).toStartWith(`Dispatch refused: agent ${other.worker} is not one`);
    const foreignProject = await call('dispatch_agent', {
      agentId: w.worker,
      projectId: other.alpha,
      text: 'hi',
    });
    expect(foreignProject.isError).toBe(true);

    for (const target of [leadSession, manager.sessionId]) {
      for (const answer of [
        await leadCall('dispatch_agent', { sessionId: target, text: 'hi' }),
        await leadCall('wait_for_agents', { sessionIds: [target] }),
      ]) {
        expect(answer.isError).toBe(true);
        expect(textOf(answer)).toContain('waiting on you');
      }
    }

    // the line removed: what was dispatched along it is out of reach, even of the status list
    expect((await h.api(w.user, 'DELETE', `/api/v1/org/lines/${leadLine}`)).status).toBe(204);
    expect(textOf(await call('agent_status', { sessionIds: [leadSession] }))).toEndWith(
      ': No such session',
    );
    expect(textOf(await call('agent_status', {}))).not.toContain(leadSession);
    expect(textOf(await call('pause_agent', { sessionId: leadSession }))).toBe(
      'Pause refused: No such session',
    );

    // the manager's run keeps the tools it started with, and they reach nothing once the chart
    // takes its last line (the worker's seat, and the line with it), then its seat
    const unseated = { agentId: w.worker, projectId: w.alpha, text: 'hi' };
    expect((await h.api(w.user, 'DELETE', `/api/v1/org/seats/${w.workerSeat}`)).status).toBe(200);
    expect(textOf(await call('dispatch_agent', unseated))).toBe(
      'Dispatch refused: your seat in the org chart has no delegate lines, so there are no agents you may dispatch.',
    );
    expect((await h.api(w.user, 'DELETE', `/api/v1/org/seats/${w.managerSeat}`)).status).toBe(200);
    expect(textOf(await call('dispatch_agent', unseated))).toBe(
      'Dispatch refused: your agent has no seat in the org chart, so there are no agents you may dispatch.',
    );

    // nothing refused reached a run; the manager was sent the hand-over alone
    await until(() => manager.sent[0]);
    expect([foreign.sent, sibling.sent, manager.sent.length]).toEqual([[], [], 1]);
    expect(runs.filter((run) => run.prompt === 'hi')).toEqual([]);
    for (const gate of ['reach-g', 'reach-l', 'reach-f', 'reach-s', 'reach-m']) {
      release(gate);
    }
  });

  // High tier (the owner's own list is a rule the owner set). Bug caught: a session an agent
  // dispatched listed as top-level once its dispatcher's row was deleted (the parent FK nulls the
  // parent), or an owner's session, one handed over to an agent, or a hand-off successor of a
  // dispatched session wrongly dropped by the dispatched mark.
  test('the top-level list leaves out a dispatched session whose dispatcher was deleted, and keeps the owner’s own', async () => {
    const w = await setUp();
    const { default: Session } = await import('../database/models/Session');
    const { handOverSession } = await import('../modules/sessions/handover');
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE tl-m');
    const receiver = await startOwn(w.user, w.manager, w.alpha, 'GATE tl-r');
    const owned = await startOwn(w.user, w.worker, w.alpha, 'GATE tl-o');
    const root = await startOwn(w.user, w.worker, w.alpha, 'GATE tl-root');
    await handOverSession(w.user, owned.sessionId, { toSessionId: receiver.sessionId, note: 'x' });
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.beta,
        text: 'GATE tl-c',
      }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));
    const result = await toolsOf(childRun)('hand_off', { state: 'a', remaining: 'b', traps: 'c' });
    const [, successor] = /^Handed off to session (\S+)\./.exec(textOf(result)) ?? [];
    const idsOf = async (): Promise<Array<string>> =>
      (await h.api(w.user, 'GET', '/api/v1/sessions?topLevel=true')).json
        .map((view: { id: string }) => view.id)
        .toSorted();
    const owners = [manager, receiver, owned, root].map((run) => run.sessionId);
    expect(await idsOf()).toEqual(owners.toSorted());

    // the dispatcher's row deleted by hand: the FK nulls the parent of the child and its successor
    await Session.destroy({ where: { id: manager.sessionId } });
    const orphans = await Session.findAll({ where: { id: [child, successor ?? ''] } });
    expect(orphans.map((row) => row.parentSessionId)).toEqual([null, null]);
    expect(await idsOf()).toEqual(owners.filter((id) => id !== manager.sessionId).toSorted());
    // the view says so too, which the client's live swap reads (an orphan has no parent to show it)
    for (const id of [child, successor ?? '']) {
      expect((await h.api(w.user, 'GET', `/api/v1/sessions/${id}`)).json.dispatched).toBe(true);
    }
    expect((await h.api(w.user, 'GET', `/api/v1/sessions/${root.sessionId}`)).json.dispatched).toBe(
      false,
    );
    for (const gate of ['tl-m', 'tl-r', 'tl-o', 'tl-root', 'tl-c']) release(gate);
  });

  // High tier (authorization: the owner's own path must not be narrowed by the chart). Bug caught:
  // the owner refused a definition that sits under another seat or has no seat at all, a session
  // the owner started recorded with a parent (so the sessions page would hide it), or a dispatched
  // one listed as top-level.
  test('leaves the owner free to start any definition, as a top-level session', async () => {
    const w = await setUp();
    const loner = await extraAgent(w, 'Loner', ['Read']);
    const underManager = await startOwn(w.user, w.worker, w.alpha, 'GATE root-w');
    const unseated = await startOwn(w.user, loner, w.alpha, 'GATE root-u');
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE root-m');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.beta,
        text: 'GATE root-c',
      }),
    );
    const topLevel = await h.api(w.user, 'GET', '/api/v1/sessions?topLevel=true');
    expect(topLevel.json.map((view: { id: string }) => view.id).toSorted()).toEqual(
      [underManager.sessionId, unseated.sessionId, manager.sessionId].toSorted(),
    );
    expect((await h.api(w.user, 'GET', `/api/v1/sessions/${child}`)).json.parentSessionId).toBe(
      manager.sessionId,
    );
    for (const gate of ['root-w', 'root-u', 'root-m', 'root-c']) release(gate);
  });
});

describe('which hub tools an agent is served', () => {
  // High tier (authorization: which tools an agent may use). Bug caught: share_image or a note tool
  // still needing the owner's tick, so an agent with an empty tool list and no seat cannot show a
  // screenshot or keep a note; or the always-on grant opening more than those tools (the dispatch
  // and attach-granted tools stay with the lines and the tool list, read_archived_notes included).
  // A third bug: an agent saved while share_image was ticked, whose list still names it, refused by
  // validation or served the tool twice.
  test('an agent with an empty tool list and no seat is served the always-on tools and nothing else', async () => {
    const w = await setUp();
    const [empty, legacy] = await Promise.all([
      extraAgent(w, 'Empty', []),
      extraAgent(w, 'Legacy', ['mcp__hub__share_image']),
    ]);
    for (const agentId of [empty, legacy]) {
      const run = await startOwn(w.user, agentId, w.alpha, `nothing ticked ${agentId}`);
      const served = (run.options.hubTools?.tools ?? []).map(
        (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
      );
      const read = await h.api(w.user, 'GET', `/api/v1/agents/${agentId}`);

      expect(served).toEqual([...alwaysOnHubTools]);
      expect(read.json.grantedHubTools).toEqual([...alwaysOnHubTools]);
    }
  });

  // High tier (authorization: which tools an agent may use). Bug caught: the git kit (worktree, git,
  // pull request read and CI read tools plus commit, sync and push) missing for an agent that can
  // change files, so it reports up that it has no git access; or given to an agent with no Edit,
  // Write or Bash, or opening a tool outside the kit (git_merge, pr_create) for a coding agent.
  test.each([['Edit'], ['Write'], ['Bash']])(
    'an agent holding %s is served the git kit by default, and one without any of them is not',
    async (codingTool) => {
      const w = await setUp();
      const [coder, reader, coderWithMerge] = await Promise.all([
        extraAgent(w, `Coder ${codingTool}`, [codingTool]),
        extraAgent(w, `Reader ${codingTool}`, ['Read', 'Grep', 'WebSearch']),
        extraAgent(w, `Merger ${codingTool}`, [codingTool, 'mcp__hub__git_merge']),
      ]);
      const servedFor = async (agentId: number): Promise<Array<string>> => {
        const run = await startOwn(w.user, agentId, w.alpha, `git kit ${agentId}`);
        const served = (run.options.hubTools?.tools ?? []).map(
          (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
        );
        const read = await h.api(w.user, 'GET', `/api/v1/agents/${agentId}`);
        expect(read.json.grantedHubTools.toSorted()).toEqual(served.toSorted());
        return served.toSorted();
      };

      expect(await servedFor(coder)).toEqual(
        [...alwaysOnHubTools, ...codingAgentHubTools].toSorted(),
      );
      expect(await servedFor(reader)).toEqual([...alwaysOnHubTools].toSorted());
      expect(await servedFor(coderWithMerge)).toEqual(
        [...alwaysOnHubTools, ...codingAgentHubTools, 'mcp__hub__git_merge'].toSorted(),
      );
    },
  );

  // High tier (authorization: which tools an agent may use). Bug caught: an agent that reads CI
  // (names ci_runs or pr_checks, with no Edit, Write or Bash) served no ci_logs, so it sees a failed
  // deploy job and cannot read why; or ci_logs given to an agent that reads no CI.
  test.each([['mcp__hub__ci_runs'], ['mcp__hub__pr_checks']])(
    'an agent naming %s without a coding tool is also served ci_logs, and one naming neither is not',
    async (ciTool) => {
      const w = await setUp();
      const [reader, other] = await Promise.all([
        extraAgent(w, `CI reader ${ciTool}`, ['Read', ciTool]),
        extraAgent(w, `Other ${ciTool}`, ['Read', 'mcp__hub__pr_list']),
      ]);
      const servedFor = async (agentId: number): Promise<Array<string>> => {
        const run = await startOwn(w.user, agentId, w.alpha, `ci reader ${agentId}`);
        return (run.options.hubTools?.tools ?? []).map(
          (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
        );
      };

      expect(await servedFor(reader)).toEqual(
        expect.arrayContaining([ciTool, 'mcp__hub__ci_logs']),
      );
      expect(await servedFor(other)).not.toContain('mcp__hub__ci_logs');
    },
  );

  // High tier (authorization: which tools an agent may use). Bug caught: an agent that reads pull
  // requests (names pr_read or pr_checks, with no Edit, Write or Bash) served no pr_proof, so it
  // scrapes the capped proof comment; or pr_proof given to an agent that reads no pull request.
  test.each([['mcp__hub__pr_read'], ['mcp__hub__pr_checks']])(
    'an agent naming %s without a coding tool is also served pr_proof, and one naming neither is not',
    async (readTool) => {
      const w = await setUp();
      const [reader, other] = await Promise.all([
        extraAgent(w, `PR reader ${readTool}`, ['Read', readTool]),
        extraAgent(w, `Other reader ${readTool}`, ['Read', 'mcp__hub__pr_list']),
      ]);
      const servedFor = async (agentId: number): Promise<Array<string>> => {
        const run = await startOwn(w.user, agentId, w.alpha, `pr reader ${agentId}`);
        return (run.options.hubTools?.tools ?? []).map(
          (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
        );
      };

      expect(await servedFor(reader)).toContain('mcp__hub__pr_proof');
      expect(await servedFor(other)).not.toContain('mcp__hub__pr_proof');
    },
  );

  // High tier (authorization: which tools an agent may use). Bug caught, one row each: hub tools
  // served from the agent's definition instead of its seat's lines, so a definition with no line
  // behind it still dispatches or asks and a seat whose lines grant a tool the definition does not
  // name goes without it; one line shape granting another's tools, or a seat with several shapes not
  // getting their union; an attach-granted tool (view_org, the library read tools, and the library
  // write tools, whose proposals a holder could fill the owner's Inbox with) granted without its name on the agent,
  // missing with it, held only by a seated agent, or changing the line-granted tools beside it; the
  // CLI's tool list disagreeing with the tools served; the agent read showing another list.
  test('a seat gets exactly the hub tools its own lines grant, plus the attach-granted ones its agent names', async () => {
    const w = await setUp();
    // every hub tool named, the attach-granted ones included; and every one but those
    // (the ssh tools are not nameable: the user's SSH access and request switch give them)
    const listed = ['Read', ...hubTools.filter((name) => !isSshToolName(name))];
    const lineOnly = ['Read', ...hubTools.filter(isLineGrantedHubTool)];
    const [lead, consulter, idle, loner, bare, grunt] = await Promise.all([
      extraAgent(w, 'Lead', listed),
      extraAgent(w, 'Consulter', listed),
      extraAgent(w, 'Idle', listed),
      extraAgent(w, 'Loner', listed),
      extraAgent(w, 'Bare', lineOnly),
      extraAgent(w, 'Grunt', ['Read']),
    ]);
    const [leadSeat, gruntSeat, consulterSeat] = await Promise.all([
      seat(w.user, lead),
      seat(w.user, grunt),
      seat(w.user, consulter),
      seat(w.user, idle),
    ]);
    // the lower line first: a seat with a leader cannot take on a seat with none (the level rule)
    await line(w.user, leadSeat, gruntSeat);
    await Promise.all([
      line(w.user, w.managerSeat, leadSeat),
      line(w.user, consulterSeat, w.workerSeat, 'consult'),
    ]);

    const dispatcher = [
      'mcp__hub__agent_status',
      'mcp__hub__answer_agent',
      'mcp__hub__dispatch_agent',
      'mcp__hub__find_holders',
      'mcp__hub__kill_agent',
      'mcp__hub__list_agents',
      'mcp__hub__pause_agent',
      'mcp__hub__resume_agent',
      'mcp__hub__stop_agent',
      'mcp__hub__wait_for_agents',
    ];
    const attached = [
      'mcp__hub__accept_task',
      'mcp__hub__api_drive',
      'mcp__hub__archive_plan',
      'mcp__hub__ask_user_question',
      'mcp__hub__browser_click',
      'mcp__hub__browser_end_drive',
      'mcp__hub__browser_navigate',
      'mcp__hub__browser_run_script',
      'mcp__hub__browser_screenshot',
      'mcp__hub__browser_snapshot',
      'mcp__hub__browser_start_drive',
      'mcp__hub__browser_type',
      'mcp__hub__change_project',
      'mcp__hub__create_task',
      'mcp__hub__delete_agent',
      'mcp__hub__delete_role',
      'mcp__hub__delete_rule',
      'mcp__hub__delete_runbook',
      'mcp__hub__edit_plan',
      // the tools to list, read and withdraw its own change requests, which holding any write tool gives
      'mcp__hub__list_library_changes',
      'mcp__hub__list_projects',
      'mcp__hub__mark_lesson_applied',
      'mcp__hub__move_task',
      'mcp__hub__plan_abandon',
      'mcp__hub__plan_answer',
      'mcp__hub__plan_defer',
      'mcp__hub__plan_revise_parent',
      'mcp__hub__plan_revisit',
      'mcp__hub__plan_start',
      'mcp__hub__plan_status',
      'mcp__hub__read_aar_pack',
      'mcp__hub__read_agent',
      'mcp__hub__read_archived_notes',
      'mcp__hub__read_board',
      'mcp__hub__read_cancelled_plans',
      'mcp__hub__read_library_change',
      'mcp__hub__read_plan',
      'mcp__hub__read_role',
      'mcp__hub__read_rule',
      'mcp__hub__read_runbook',
      'mcp__hub__read_task',
      'mcp__hub__read_tools',
      'mcp__hub__recon',
      'mcp__hub__record_lesson',
      'mcp__hub__release_library_change',
      'mcp__hub__report_understanding',
      'mcp__hub__review_lesson',
      'mcp__hub__stepper',
      'mcp__hub__submit_aar',
      'mcp__hub__suggest_hub_change',
      'mcp__hub__unwatch',
      'mcp__hub__update_task',
      'mcp__hub__view_org',
      'mcp__hub__watch',
      'mcp__hub__withdraw_library_change',
      'mcp__hub__write_agent',
      'mcp__hub__write_org',
      'mcp__hub__write_project',
      'mcp__hub__write_role',
      'mcp__hub__write_rule',
      'mcp__hub__write_runbook',
      // the git and GitHub tools, attach-granted too
      'mcp__hub__ci_logs',
      'mcp__hub__ci_rerun_failed',
      'mcp__hub__ci_runs',
      'mcp__hub__git_attach_github',
      'mcp__hub__git_commit',
      'mcp__hub__git_diff',
      'mcp__hub__git_log',
      'mcp__hub__git_merge',
      'mcp__hub__git_push',
      'mcp__hub__git_read',
      'mcp__hub__git_show',
      'mcp__hub__git_status',
      'mcp__hub__git_sync',
      'mcp__hub__issue_comment',
      'mcp__hub__issue_create',
      'mcp__hub__issue_list',
      'mcp__hub__issue_read',
      'mcp__hub__pr_checks',
      'mcp__hub__pr_comment',
      'mcp__hub__pr_create',
      'mcp__hub__pr_diff',
      'mcp__hub__pr_list',
      'mcp__hub__pr_merge',
      'mcp__hub__pr_proof',
      'mcp__hub__pr_read',
      'mcp__hub__pr_update',
      'mcp__hub__wait_for_checks',
      'mcp__hub__wait_for_run',
      'mcp__hub__watch_run',
      'mcp__hub__workflow_dispatch',
      'mcp__hub__worktree_create',
      'mcp__hub__worktree_remove',
      'mcp__hub__worktree_status',
      // the scheduled-job tools, attach-granted too
      'mcp__hub__create_scheduled_job',
      'mcp__hub__delete_scheduled_job',
      'mcp__hub__list_scheduled_jobs',
      'mcp__hub__preview_schedule',
      'mcp__hub__read_scheduled_job',
      'mcp__hub__read_scheduled_run',
      'mcp__hub__read_scheduled_runs',
      'mcp__hub__run_scheduled_job_now',
      'mcp__hub__update_scheduled_job',
      // the Services tools, attach-granted too
      'mcp__hub__services_start',
      'mcp__hub__services_status',
    ].toSorted();
    // every agent has share_image and the note tools, whatever its tool list and lines say
    const always: Array<string> = [...alwaysOnHubTools];
    const rows = [
      [w.manager, [...dispatcher, ...always].toSorted()],
      [w.worker, ['mcp__hub__ask_agent', 'mcp__hub__consult_agent', ...always].toSorted()],
      [lead, [...dispatcher, 'mcp__hub__ask_agent', ...attached, ...always].toSorted()],
      [consulter, ['mcp__hub__consult_agent', ...attached, ...always].toSorted()],
      [idle, [...attached, ...always].toSorted()],
      [loner, [...attached, ...always].toSorted()],
      [bare, always],
    ] as const;
    // each row its own agent and session, so they run side by side
    const seen = await Promise.all(
      rows.map(async ([agentId]) => {
        const run = await startOwn(w.user, agentId, w.alpha, `grant ${agentId}`);
        const served = (run.options.hubTools?.tools ?? []).map(
          (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
        );
        const read = await h.api(w.user, 'GET', `/api/v1/agents/${agentId}`);
        return [agentId, served, run.options.tools, read.json.grantedHubTools];
      }),
    );
    expect(seen).toEqual(
      rows.map(([agentId, granted]) => [agentId, granted, ['Read', ...granted], granted]),
    );
  });

  // High tier (authorization). Bug caught: an attach-granted tool (view_org, read_rule as one of the
  // library read tools, list_projects, services_status and services_start, and write_rule as one of
  // the write tools, which share the check) still
  // answering once its name is taken off the agent, because the grant was fixed when the session
  // started, so a proposal still reaches the Inbox; or the agent read still listing it.
  test('taking an attached tool off the agent refuses its next call in a running session', async () => {
    const w = await setUp();
    const viewer = await extraAgent(w, 'Viewer', [
      'Read',
      'mcp__hub__change_project',
      'mcp__hub__list_projects',
      'mcp__hub__read_rule',
      'mcp__hub__services_start',
      'mcp__hub__services_status',
      'mcp__hub__view_org',
      'mcp__hub__write_rule',
    ]);
    const run = await startOwn(w.user, viewer, w.alpha, 'view, then lose it');
    const call = toolsOf(run);
    const proposal = {
      reason: 'a house rule',
      name: 'House',
      description: 'Applies always',
      content: 'Be kind.',
      trigger: 'ALWAYS',
    };
    expect((await call('view_org', {})).isError).toBeUndefined();
    expect((await call('read_rule', {})).isError).toBeUndefined();
    expect((await call('list_projects', {})).isError).toBeUndefined();
    expect((await call('write_rule', proposal)).isError).toBeUndefined();
    expect((await call('change_project', { projectId: w.beta })).isError).toBeUndefined();
    expect((await call('services_status', {})).isError).toBeUndefined();
    expect((await call('services_start', {})).isError).toBeUndefined();

    const updated = await h.api(
      w.user,
      'PUT',
      `/api/v1/agents/${viewer}`,
      agentBody('Viewer', ['Read'], [w.alpha, w.beta]),
    );
    expect(updated.status).toBe(200);
    const refused = [await call('view_org', {}), await call('view_org', { agentId: viewer })];
    expect(refused.map((answer) => [answer.isError, textOf(answer)])).toEqual(
      Array(2).fill([
        true,
        'View refused: view_org is no longer available to your agent, so it shows nothing. If you still need it, ask the owner to give it back to you.',
      ]),
    );
    const readRefused = await call('read_rule', {});
    expect([readRefused.isError, textOf(readRefused)]).toEqual([
      true,
      'Read refused: read_rule is no longer available to your agent, so it shows nothing. If you still need it, ask the owner to give it back to you.',
    ]);
    const listRefused = await call('list_projects', {});
    expect([listRefused.isError, textOf(listRefused)]).toEqual([
      true,
      'Read refused: list_projects is no longer available to your agent, so it shows nothing. If you still need it, ask the owner to give it back to you.',
    ]);
    const moveRefused = await call('change_project', { projectId: w.alpha });
    expect([moveRefused.isError, textOf(moveRefused)]).toEqual([
      true,
      'Move refused: change_project is no longer available to your agent, so it moves nothing. If you still need it, ask the owner to give it back to you.',
    ]);
    const servicesRefused = [await call('services_status', {}), await call('services_start', {})];
    expect(servicesRefused.map((answer) => [answer.isError, textOf(answer)])).toEqual([
      [
        true,
        'Services status refused: services_status is no longer available to your agent, so it shows nothing. If you still need it, ask the owner to give it back to you.',
      ],
      [
        true,
        'Services not started: services_start is no longer available to your agent, so it starts nothing. If you still need it, ask the owner to give it back to you.',
      ],
    ]);
    const writeRefused = await call('write_rule', { ...proposal, name: 'House two' });
    expect([writeRefused.isError, textOf(writeRefused)]).toEqual([
      true,
      'Proposal refused: write_rule is no longer available to your agent, so it submits nothing. If you still need it, ask the owner to give it back to you.',
    ]);
    const pending = await ownerApi(w.user, 'GET', '/api/v1/library-changes');
    expect(pending.json.map((change: { targetName: string }) => change.targetName)).toEqual([
      'House',
    ]);
    const read = await h.api(w.user, 'GET', `/api/v1/agents/${viewer}`);
    // only the tools every agent has are left
    expect(read.json.grantedHubTools).toEqual([...alwaysOnHubTools]);
  });

  /*
   * change_project (claude/tools/changeProject.ts, sessions/hubProject.ts). The destination rules are
   * High tier (authorization: which folders an agent may enter), one row for each way the answer
   * differs; the move through the real app is one Medium-tier flow.
   */
  describe('change_project', () => {
    // The row a session holds, as [projectId, noProject].
    const rowOf = async (sessionId: string): Promise<[number | null, boolean]> => {
      const { default: Session } = await import('../database/models/Session');
      const row = await Session.findByPk(sessionId);
      return [row?.projectId ?? null, row?.noProject ?? false];
    };

    // High tier (authorization). Bug caught: a session moved into a project its agent is not
    // attached to, another user's, a missing one, or one still cloning, so an agent reads or writes
    // a folder the owner never gave it; a refusal that does not list the agent's own projects (it
    // cannot act on it) or that tells a missing project from another user's; moving to the project
    // it is in, or to no project twice, reported as a move; a move to no project that leaves the
    // row's flag unset, so the next run has no folder.
    interface MoveCase {
      name: string;
      to: 'alpha' | 'gamma' | 'foreign' | 'missing' | 'cloning' | 'none' | 'omitted';
      // a move made first, to set the scene
      first?: 'none';
      refused: boolean;
      says?: string;
    }
    const moveCases: Array<MoveCase> = [
      { name: 'a project the agent is not attached to', to: 'gamma', refused: true },
      { name: "another user's project", to: 'foreign', refused: true },
      { name: 'a project that does not exist', to: 'missing', refused: true },
      { name: 'an attached project still cloning', to: 'cloning', refused: true },
      {
        name: 'no project named, which lists and moves nothing',
        to: 'omitted',
        refused: false,
        says: 'You are in the project alpha',
      },
      {
        name: 'the project it is in',
        to: 'alpha',
        refused: false,
        says: 'already in the project alpha',
      },
      {
        name: 'no project',
        to: 'none',
        refused: false,
        says: 'starts your next one in the empty scratch folder',
      },
      {
        name: 'no project when it is already there',
        to: 'none',
        first: 'none',
        refused: false,
        says: 'already in no project',
      },
    ];
    test.each(moveCases)('answers $name', async ({ to, first: before, refused, says }) => {
      const w = await setUp();
      const mover = await h.newAgent(w.user, {
        name: 'Mover',
        tools: ['Read', 'mcp__hub__change_project'],
        projectIds: [w.alpha],
      });
      const gamma = await h.newProject(w.user, 'gamma');
      const foreign = await h.newProject(await h.newUser(), 'foreign');
      const { default: Project } = await import('../database/models/Project');
      const { default: AgentProject } = await import('../database/models/AgentProject');
      const cloning = await Project.create({
        userId: w.user,
        name: 'clone',
        githubUrl: 'https://github.com/owner/repo',
        workspacePath: null,
        status: 'cloning',
      });
      if (to === 'cloning') {
        await AgentProject.create({ agentId: mover, projectId: cloning.id, userId: w.user });
      }
      const ids: Record<MoveCase['to'], number | null | undefined> = {
        alpha: w.alpha,
        gamma,
        foreign,
        missing: 2_000_000_000,
        cloning: cloning.id,
        none: null,
        omitted: undefined,
      };
      const run = await startOwn(w.user, mover, w.alpha, `move to ${to}`);
      const call = toolsOf(run);
      if (before !== undefined) await call('change_project', { projectId: ids[before] });
      const answer = await call('change_project', { projectId: ids[to] });
      expect(answer.isError === true).toBe(refused);
      const text = textOf(answer);
      if (refused) {
        expect(text).toContain(
          `Project ${ids[to]} is not one of your projects that can be worked in.`,
        );
        expect(text).toContain(`alpha (projectId ${w.alpha})`);
        expect(text).not.toContain('foreign');
        expect(text.includes('Attached but not ready to work in: clone')).toBe(to === 'cloning');
        expect(await rowOf(run.sessionId)).toEqual([w.alpha, false]);
      } else {
        expect(text).toContain(says ?? '');
        expect(await rowOf(run.sessionId)).toEqual(to === 'none' ? [null, true] : [w.alpha, false]);
      }
    });

    // High tier (authorization). Bug caught: a project linked to the agent's org group left out of
    // the list change_project prints or refused as a destination (the link would grant nothing a
    // session can use), or still accepted after the seat left the group.
    test('moves to a project its org group is linked to, until its seat leaves the group', async () => {
      const w = await setUp();
      const mover = await h.newAgent(w.user, {
        name: 'Mover',
        tools: ['Read', 'mcp__hub__change_project'],
        projectIds: [w.alpha],
      });
      const moverSeat = await seat(w.user, mover);
      const group = (await h.api(w.user, 'POST', '/api/v1/org/groups', { name: 'Software' })).json
        .id as number;
      await h.api(w.user, 'PUT', '/api/v1/org/groups/projects', {
        groupIds: [group],
        changes: { projects: { add: [w.beta], remove: [] } },
      });
      const assign = async (groupId: number | null): Promise<void> => {
        const moved = await h.api(w.user, 'POST', '/api/v1/org/groups/assign', {
          seatIds: [moverSeat],
          groupId,
        });
        expect(moved.status).toBe(200);
      };

      const run = await startOwn(w.user, mover, w.alpha, 'group-linked move');
      const call = toolsOf(run);
      const refused = await call('change_project', { projectId: w.beta });
      expect(refused.isError).toBe(true);

      await assign(group);
      expect(textOf(await call('change_project', {}))).toContain(`beta (projectId ${w.beta})`);
      const moved = await call('change_project', { projectId: w.beta });
      expect(moved.isError).toBeUndefined();
      expect(await rowOf(run.sessionId)).toEqual([w.beta, false]);

      await assign(null);
      await call('change_project', { projectId: w.alpha });
      expect((await call('change_project', { projectId: w.beta })).isError).toBe(true);
    });

    // Medium tier (the move through the real app). Bug caught: the row not written or not pushed to
    // the owner's open client (the header keeps the old project until a reload); the next run still
    // working in the old folder; a move into no project that leaves a scratch folder behind or
    // loses it for the next run; moving out of scratch again failing; the run that made the move
    // given another folder than the one it started in.
    test('a session moves between projects and no project, and its next run starts in the new folder', async () => {
      const w = await setUp();
      const mover = await extraAgent(w, 'Mover', ['Read', 'mcp__hub__change_project']);
      const { default: Project } = await import('../database/models/Project');
      const { scratchPath } = await import('../modules/projects/workspace');
      const folder = async (id: number): Promise<string> =>
        (await Project.findByPk(id))?.workspacePath ?? '';
      const [alphaDir, betaDir] = [await folder(w.alpha), await folder(w.beta)];

      const socket = await ownerSocket(w.user);
      const first = await startOwn(w.user, mover, w.alpha, 'work in alpha');
      expect(first.options.cwd).toBe(alphaDir);
      const { sessionId } = first;
      const call = toolsOf(first);
      const next = async (text: string): Promise<Run> => {
        socket.send({ type: 'send', sessionId, text });
        return until(() => runs.find((candidate) => candidate.prompt === text));
      };
      const pushed = (): Array<[number | null, boolean]> =>
        socket.received
          .filter((m) => m.type === 'rowUpdated' && m.kind === 'session' && m.row.id === sessionId)
          .map((m) => [m.row.projectId, m.row.noProject]);

      // an agent told only a project's name learns its id by calling with none
      const listed = await call('change_project', {});
      expect(textOf(listed)).toContain(`beta (projectId ${w.beta})`);
      const toBeta = await call('change_project', { projectId: w.beta });
      expect(textOf(toBeta)).toContain(`the project beta (projectId ${w.beta})`);
      await until(() => (pushed().at(-1)?.[0] === w.beta ? true : undefined));
      expect((await next('now in beta')).options.cwd).toBe(betaDir);

      const toScratch = await call('change_project', { projectId: null });
      expect(textOf(toScratch)).toContain('no project');
      await until(() => (pushed().at(-1)?.[1] === true ? true : undefined));
      const scratchRun = await next('now in scratch');
      expect(scratchRun.options.cwd).toBe(scratchPath(sessionId));
      // the run's folder goes when the run closes, so the move out leaves nothing behind
      await until(() => (scratchRun.finished ? true : undefined));
      await call('change_project', { projectId: w.alpha });
      expect((await next('back in alpha')).options.cwd).toBe(alphaDir);
      expect(existsSync(scratchPath(sessionId))).toBe(false);
      // the first run kept the folder it started in
      expect(first.options.cwd).toBe(alphaDir);
    });

    // A mover dispatched by a manager: the manager's seat leads the mover's, and the manager holds a
    // gated run, so the mover's reports reach it as hub messages.
    const dispatchedMover = async (
      gate: string,
    ): Promise<{ w: World; manager: Run; child: string; moverRun: Run; betaDir: string }> => {
      const w = await setUp();
      const mover = await extraAgent(w, 'Mover', ['Read', 'mcp__hub__change_project']);
      await line(w.user, w.managerSeat, await seat(w.user, mover));
      const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${gate}-m manage`);
      const child = dispatched(
        await toolsOf(manager)('dispatch_agent', {
          agentId: mover,
          projectId: w.alpha,
          text: `GATE ${gate}-c`,
        }),
      );
      const moverRun = await until(() => runs.find((run) => run.sessionId === child));
      const { default: Project } = await import('../database/models/Project');
      const betaDir = (await Project.findByPk(w.beta))?.workspacePath ?? '';
      return { w, manager, child, moverRun, betaDir };
    };

    // Calls change_project with the move's own zero-delay timer held, and returns what the call
    // answered with the timer's handlers, so a test decides what happens before the move fires.
    const callHoldingMove = async (
      run: Run,
      projectId: number,
    ): Promise<{ answer: ToolText; moves: Array<() => void> }> => {
      const realSetTimeout = globalThis.setTimeout;
      const moves: Array<() => void> = [];
      const holding = spyOn(globalThis, 'setTimeout').mockImplementation(((
        handler: () => void,
        ms?: number,
      ) => {
        if (ms === 0 && (new Error().stack ?? '').includes('moveSoon')) {
          moves.push(handler);
          return 0;
        }
        return realSetTimeout(handler, ms);
      }) as unknown as typeof setTimeout);
      try {
        const answer = await toolsOf(run)('change_project', { projectId });
        return { answer, moves };
      } finally {
        holding.mockRestore();
      }
    };

    // Medium tier. Bug caught: a session that moved itself sitting idle until someone sends another
    // message (card #1162); the restarted run lost to its dispatcher or reported to it twice; a call
    // that moved nothing (a list, the project it is in, a refusal) still restarting the session.
    test('Medium: a session that moved itself sits idle, or restarts twice or loses its dispatcher, instead of carrying on once in the new folder', async () => {
      const { w, manager, child, moverRun, betaDir } = await dispatchedMover('mv1');
      const call = toolsOf(moverRun);
      await call('change_project', {});
      await call('change_project', { projectId: w.alpha });
      expect((await call('change_project', { projectId: 2_000_000_000 })).isError).toBe(true);
      await h.api(w.user, 'GET', '/api/v1/health');
      await Bun.sleep(20);
      expect(runs.filter((run) => run.sessionId === child)).toHaveLength(1);

      await call('change_project', { projectId: w.beta });
      const carriedOn = await until(() =>
        runs.find((run) => run.sessionId === child && run !== moverRun),
      );
      expect(moverRun.cancelled).toBe(true);
      expect(carriedOn.options.cwd).toBe(betaDir);
      expect(carriedOn.prompt).toStartWith('<hub-message>\n');
      expect(carriedOn.prompt).toContain('You moved to the project beta');
      await until(() => (carriedOn.finished ? true : undefined));
      const [report] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
      expect(report).toContain(`Session ${child}: finished, after being interrupted once.`);
      expect(report).toContain('You moved to the project beta');
      await h.api(w.user, 'GET', '/api/v1/health');
      expect(manager.sent).toHaveLength(1);
      expect(runs.filter((run) => run.sessionId === child)).toHaveLength(2);
      release('mv1-m');
    });

    // High tier (a stop or pause is the owner's or a lead's word). Bug caught: a session whose step
    // was ended (by the owner's stop or pause, whose hold must stand, or by a cancel that holds
    // nothing, such as a hand-off) woken by its own move, running again where it was told to stop.
    test.each(['stop', 'pause', 'cancel'] as const)(
      'High: a session whose step ended by a %s is not woken by its own move',
      async (verb) => {
        const { w, child, moverRun } = await dispatchedMover(`mv2${verb}`);
        const before = runs.filter((run) => run.sessionId === child).length;
        const { answer, moves } = await callHoldingMove(moverRun, w.beta);
        expect(textOf(answer)).toContain('the project beta');
        expect(moves).toHaveLength(1);
        if (verb === 'cancel') {
          const { stopTurn } = await import('../modules/sessions/turns');
          await stopTurn(child);
        } else {
          const { pauseSession } = await import('../modules/sessions/pause');
          const { interruptAndHold } = await import('../modules/sessions/holdInterrupt');
          await pauseSession(w.user, child, { by: 'owner' }, { stopped: verb === 'stop' });
          await interruptAndHold(child, verb, 'owner');
        }
        expect(moverRun.cancelled).toBe(true);
        for (const move of moves) move();
        await h.api(w.user, 'GET', '/api/v1/health');
        await Bun.sleep(20);
        expect(runs.filter((run) => run.sessionId === child)).toHaveLength(before);
      },
    );

    // Medium tier. Bug caught: the run a mid-run move restarts built its hub tools (and so its inbox)
    // with the hub's own attach instead of the session's, so a later wake of the moved session (a
    // report from its own child) started a run owed to nobody and its dispatcher never heard of it.
    test('Medium: a session moved mid-run loses its dispatcher on a later wake', async () => {
      const { w, manager, child, moverRun } = await dispatchedMover('mv4');
      await toolsOf(moverRun)('change_project', { projectId: w.beta });
      const carriedOn = await until(() =>
        runs.find((run) => run.sessionId === child && run !== moverRun),
      );
      await until(() => (carriedOn.finished ? true : undefined));
      await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
      const { sendHubMessage } = await import('../modules/sessions/dispatch');
      await sendHubMessage(w.user, child, 'a child of yours reported', null);
      const [, later] = await until(() => (manager.sent.length > 1 ? manager.sent : undefined));
      expect(later).toContain(`Session ${child}: finished.`);
      release('mv4-m');
    });

    test('Medium: a worker the hub moves itself (default attach) loses its lead, so its report reaches no one or twice', async () => {
      const { w, manager, child, moverRun } = await dispatchedMover('mv5');
      const { moveSession, sendHubMessage } = await import('../modules/sessions/dispatch');
      moveSession(w.user, child, 'Your worktree was removed; you work in the shared folder now.');
      const carriedOn = await until(() =>
        runs.find((run) => run.sessionId === child && run !== moverRun),
      );
      expect(moverRun.cancelled).toBe(true);
      await until(() => (carriedOn.finished ? true : undefined));
      const [report] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
      expect(report).toContain(`Session ${child}: finished, after being interrupted once.`);
      expect(report).toContain('Your worktree was removed');
      await h.api(w.user, 'GET', '/api/v1/health');
      await Bun.sleep(20);
      expect(manager.sent).toHaveLength(1);
      await sendHubMessage(w.user, child, 'a child of yours reported', null);
      const [, later] = await until(() => (manager.sent.length > 1 ? manager.sent : undefined));
      expect(later).toContain(`Session ${child}: finished.`);
      release('mv5-m');
    });

    // Medium tier. Bug caught: a run that ended on its own after calling change_project settled and
    // handed its report up, so the run the move then started settled with nobody to report to and
    // the dispatcher never heard the real result.
    test('Medium: a move after the run ended on its own starts a run owed to nobody', async () => {
      const { w, manager, child, moverRun } = await dispatchedMover('mv3');
      // the move's own zero-delay timer is held until the test lets it go, after the run has ended
      const { moves: held } = await callHoldingMove(moverRun, w.beta);
      expect(held).toHaveLength(1);
      release('mv3-c');
      await until(() => (moverRun.finished ? true : undefined));
      const [premature] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
      expect(premature).toContain(`Session ${child}: finished.`);
      for (const move of held) move();
      const carriedOn = await until(() =>
        runs.find((run) => run.sessionId === child && run !== moverRun),
      );
      expect(carriedOn.prompt).toContain('You moved to the project beta');
      const [, real] = await until(() => (manager.sent.length > 1 ? manager.sent : undefined));
      expect(real).toContain(`Session ${child}: finished.`);
      expect(real).toContain('You moved to the project beta');
      release('mv3-m');
    });
  });

  // Medium tier (view_org's read of the chart), with its cross-user negative. Bug caught: the whole
  // chart leaving out a seat, a line, a set switch or an owner line, or showing another user's; an
  // agent's place showing reach or hub tools other than the chart grants, or line text that is not
  // what buildLineContext gives a session of it; another user's agent told apart from a missing one.
  test("view_org shows the chart, and one agent's place as a session of it gets it", async () => {
    const w = await setUp();
    const other = await setUp();
    const created = await h.api(w.user, 'POST', '/api/v1/agents', {
      ...agentBody('Analyst', ['Read', 'mcp__hub__view_org'], [w.alpha]),
      description: 'Reads the chart',
    });
    expect(created.status).toBe(201);
    const analyst = created.json.id as number;
    const analystSeat = await seat(w.user, analyst, 2);
    await line(w.user, analystSeat, w.workerSeat, 'consult');
    const briefed = await h.api(w.user, 'POST', '/api/v1/org/lines', {
      fromSeatId: w.managerSeat,
      toSeatId: analystSeat,
      kind: 'delegate',
      backBrief: true,
    });
    expect(briefed.status).toBe(201);
    const owned = await h.api(w.user, 'POST', '/api/v1/org/owner-lines', {
      seatId: w.managerSeat,
    });
    expect(owned.status).toBe(201);

    const call = toolsOf(await startOwn(w.user, analyst, w.alpha, 'where am I'));
    const chart = textOf(await call('view_org', {}));
    expect(chart.split('\n').filter((row) => row.startsWith('- '))).toEqual([
      `- Analyst (agentId ${analyst}): Reads the chart`,
      `- Manager (agentId ${w.manager})`,
      `- Worker (agentId ${w.worker})`,
      `- Analyst (agentId ${analyst}) <-> Worker (agentId ${w.worker}) (consult)`,
      `- Manager (agentId ${w.manager}) -> Analyst (agentId ${analyst}) (delegate; back brief on, closing checklist on, max running 2)`,
      `- Manager (agentId ${w.manager}) -> Worker (agentId ${w.worker}) (delegate; closing checklist on)`,
      `- Manager (agentId ${w.manager})`,
    ]);

    const { buildLineContext } = await import('../modules/claude/context/lineContext');
    const blocks = await buildLineContext({ id: w.worker, userId: w.user });
    const place = textOf(await call('view_org', { agentId: w.worker }));
    expect(blocks.map((block) => block.kind)).toEqual(['chain', 'consult', 'ask', 'debrief']);
    expect(place).toEndWith(blocks.map(({ title, text }) => `## ${title}\n\n${text}`).join('\n\n'));
    for (const section of [
      `May be dispatched by:\n- Manager (agentId ${w.manager})\n`,
      'May dispatch:\n- none\n',
      `Consults, or is consulted by:\n- Analyst (agentId ${analyst}): Reads the chart\n`,
      `Hub tools: ${['mcp__hub__ask_agent', 'mcp__hub__consult_agent', ...alwaysOnHubTools].toSorted().join(', ')}\n`,
    ]) {
      expect(place).toContain(section);
    }

    const missing = await call('view_org', { agentId: 999_999_999 });
    const foreign = await call('view_org', { agentId: other.worker });
    expect([foreign.isError, textOf(foreign).replace(String(other.worker), 'N')]).toEqual([
      missing.isError,
      textOf(missing).replace('999999999', 'N'),
    ]);
    expect(missing.isError).toBe(true);
  });

  // Medium tier (read_agent, read_role, read_rule, read_runbook), with their cross-user negative.
  // Bug caught: a list that leaves out an item, shows another user's, or is not by name; a whole
  // item that cuts its text, or names the agents that get a rule (or the rules an agent gets)
  // differently from the role and exclusion rules the Library pages use; an agent, rule or runbook
  // shown without its roles, or a role without who holds it and what it carries, so an agent
  // proposing roles cannot see what they reach; an agent shown without a list write_agent replaces
  // (its tools as stored, the rules and runbooks attached by hand, its exclusions, its projects'
  // ids, defaultWatch, boardScope), so an agent replaces exclusions it could not see; list_projects without a project's description
  // (or making one up for a project with none), its status or where it lives, or listing another
  // user's project; another user's item told apart from a missing one.
  test("the library read tools list the owner's items and show one whole, as the Library resolves it", async () => {
    const w = await setUp();
    // the other user needs only an agent to be told apart from a missing one
    const otherUser = await h.newUser();
    // The library is seeded with inserts: what the test reads is how the tools resolve it, not the
    // endpoints that wrote it.
    const alphaContent = 'Keep docs short.\n\n- first\n- second';
    const deployContent = '1. Build\n2. Ship\n\n```sh\nmake ship\n```';
    const [role, design, foreignRole, otherAgent] = await Promise.all([
      h.newRole(w.user, 'engineering'),
      h.newRole(w.user, 'Design'),
      h.newRole(otherUser, 'theirs'),
      h.newAgent(otherUser, { name: 'Worker' }),
    ]);
    const [zetaId, alphaId, deployId, foreignRule, foreignRunbook] = await Promise.all([
      h.newRule(w.user, {
        name: 'Zeta rule',
        description: 'About Zeta rule',
        content: 'Run the tests.',
        trigger: { by: 'ALWAYS' },
      }),
      h.newRule(w.user, {
        name: 'alpha rule',
        description: 'About alpha rule',
        content: alphaContent,
        trigger: { by: 'GLOB', globs: ['src/**', '*.md'] },
        roleIds: [role],
      }),
      h.newRunbook(w.user, { name: 'Deploy', description: 'How to ship', content: deployContent }),
      h.newRule(otherUser, {
        name: 'Other rule',
        description: 'About Other rule',
        content: 'Not yours.',
        trigger: { by: 'ALWAYS' },
      }),
      h.newRunbook(otherUser, { name: 'Other book', description: 'No', content: 'x' }),
    ]);
    const zeta = { id: zetaId };
    const alpha = { id: alphaId, content: alphaContent };
    const deploy = { id: deployId, content: deployContent };
    const readTools = [
      'Read',
      'mcp__hub__list_projects',
      'mcp__hub__read_agent',
      'mcp__hub__read_role',
      'mcp__hub__read_rule',
      'mcp__hub__read_runbook',
    ];
    const seedReader = async (name: string, extra: object): Promise<{ id: number }> => ({
      id: await h.newAgent(w.user, { name, tools: readTools, projectIds: [w.alpha], ...extra }),
    });
    const [reader, roled, excluder] = await Promise.all([
      seedReader('Reader', {
        description: 'Reads the library',
        ruleIds: [zeta.id],
        runbookIds: [deploy.id],
        roleIds: [role],
      }),
      seedReader('Roled', { roleIds: [role] }),
      seedReader('Excluder', { roleIds: [role], excludedRuleIds: [alpha.id] }),
    ]);
    const foreign = {
      agent: otherAgent,
      rule: foreignRule,
      runbook: foreignRunbook,
      role: foreignRole,
    };

    const call = toolsOf(await startOwn(w.user, reader.id, w.alpha, 'read the library'));
    const rows = async (tool: string) =>
      textOf(await call(tool, {}))
        .split('\n')
        .filter((row) => row.startsWith('- '));
    expect(await rows('read_agent')).toEqual([
      `- Excluder (agentId ${excluder.id})`,
      `- Manager (agentId ${w.manager})`,
      `- Reader (agentId ${reader.id}): Reads the library`,
      `- Roled (agentId ${roled.id})`,
      `- Worker (agentId ${w.worker})`,
    ]);
    expect(await rows('read_rule')).toEqual([
      `- alpha rule (ruleId ${alpha.id}): About alpha rule [GLOB src/**, *.md]`,
      `- Zeta rule (ruleId ${zeta.id}): About Zeta rule [ALWAYS]`,
    ]);
    expect(await rows('read_runbook')).toEqual([`- Deploy (runbookId ${deploy.id}): How to ship`]);
    const { default: Project } = await import('../database/models/Project');
    await Project.update({ description: 'The main app' }, { where: { id: w.alpha } });
    const places = new Map<number, string>(
      (await Project.findAll({ where: { userId: w.user } })).map((project) => [
        project.id,
        project.workspacePath ?? '',
      ]),
    );
    expect(textOf(await call('list_projects', {}))).toBe(
      [
        'Projects:',
        `- alpha (projectId ${w.alpha}; ready; at workspace ${places.get(w.alpha)}): The main app`,
        `- beta (projectId ${w.beta}; ready; at workspace ${places.get(w.beta)}): no description`,
      ].join('\n'),
    );
    expect(await rows('read_role')).toEqual([
      `- Design (roleId ${design}): 0 agents, 0 rules, 0 runbooks`,
      `- engineering (roleId ${role}): 3 agents, 1 rule, 0 runbooks`,
    ]);
    expect(textOf(await call('read_role', { roleId: role }))).toBe(
      [
        `engineering (roleId ${role})`,
        '',
        'Agents that hold it:',
        `- Excluder (agentId ${excluder.id})`,
        `- Reader (agentId ${reader.id})`,
        `- Roled (agentId ${roled.id})`,
        '',
        'Rules it carries:',
        `- alpha rule (ruleId ${alpha.id})`,
        '',
        'Runbooks it carries:',
        '- none',
      ].join('\n'),
    );

    expect(textOf(await call('read_agent', { agentId: reader.id }))).toBe(
      [
        `Reader (agentId ${reader.id})`,
        'Description: Reads the library',
        'Model: haiku',
        'Effort: low',
        'Tools: Read, mcp__hub__list_projects, mcp__hub__read_agent, mcp__hub__read_role, mcp__hub__read_rule, mcp__hub__read_runbook',
        `Hub tools it has: ${['mcp__hub__list_projects', 'mcp__hub__read_agent', 'mcp__hub__read_role', 'mcp__hub__read_rule', 'mcp__hub__read_runbook', ...alwaysOnHubTools].toSorted().join(', ')}`,
        `Projects: alpha (projectId ${w.alpha})`,
        'Projects through its org group: none',
        'Remote MCP servers: none',
        `Roles: engineering (roleId ${role})`,
        `Rules attached by hand: Zeta rule (ruleId ${zeta.id})`,
        `Runbooks attached by hand: Deploy (runbookId ${deploy.id})`,
        'Excluded rules: none',
        'Excluded runbooks: none',
        'Default watch: task',
        'Board read access (boardScope): reach',
        'Board edit access (boardGrants): none',
        '',
        'Rules it gets:',
        `- alpha rule (ruleId ${alpha.id})`,
        `- Zeta rule (ruleId ${zeta.id})`,
        '',
        'Runbooks it gets:',
        `- Deploy (runbookId ${deploy.id})`,
        '',
        `Definition (Version ${textVersion('You are Reader.')}; write_agent edits take it):`,
        '',
        'You are Reader.',
      ].join('\n'),
    );
    // an agent replaces exclusions it could not see: write_agent's excludedRuleIds replaces the list
    expect(
      textOf(await call('read_agent', { agentId: excluder.id }))
        .split('\n')
        .filter((row) => row.startsWith('Excluded ')),
    ).toEqual([`Excluded rules: alpha rule (ruleId ${alpha.id})`, 'Excluded runbooks: none']);
    expect(textOf(await call('read_rule', { ruleId: alpha.id }))).toBe(
      [
        `alpha rule (ruleId ${alpha.id})`,
        'Description: About alpha rule',
        'Trigger: GLOB src/**, *.md',
        `Roles: engineering (roleId ${role})`,
        '',
        'Agents that get it:',
        `- Reader (agentId ${reader.id})`,
        `- Roled (agentId ${roled.id})`,
        '',
        `Content (Version ${textVersion(alpha.content)}; write_rule edits take it):`,
        '',
        alpha.content,
      ].join('\n'),
    );
    expect(textOf(await call('read_runbook', { runbookId: deploy.id }))).toBe(
      [
        `Deploy (runbookId ${deploy.id})`,
        'Description: How to ship',
        'Roles: none',
        '',
        'Agents that get it:',
        `- Reader (agentId ${reader.id})`,
        '',
        `Content (Version ${textVersion(deploy.content)}; write_runbook edits take it):`,
        '',
        deploy.content,
      ].join('\n'),
    );

    for (const [tool, field, id] of [
      ['read_agent', 'agentId', foreign.agent],
      ['read_rule', 'ruleId', foreign.rule],
      ['read_runbook', 'runbookId', foreign.runbook],
      ['read_role', 'roleId', foreign.role],
    ] as const) {
      const missing = await call(tool, { [field]: 999_999_999 });
      const notYours = await call(tool, { [field]: id });
      expect(missing.isError).toBe(true);
      expect([notYours.isError, textOf(notYours).replace(String(id), 'N')]).toEqual([
        true,
        textOf(missing).replace('999999999', 'N'),
      ]);
    }
  });

  // Medium tier (read_tools). Bug caught: a list that labels a line-granted tool "attach" (or the
  // reverse), or the cleanup-session tool as "org lines", so an agent advising the owner tells him to
  // tick a tool that grants nothing or to draw a line that does not grant it.
  test('read_tools lists every tool with how it is granted', async () => {
    const w = await setUp();
    const agent = await h.newAgent(w.user, {
      name: 'Advisor',
      tools: ['mcp__hub__read_tools'],
      projectIds: [w.alpha],
    });
    const call = toolsOf(await startOwn(w.user, agent, w.alpha, 'which tools'));
    const list = textOf(await call('read_tools', {}));
    expect(list).toContain(
      'mcp__hub__dispatch_agent (Org Dispatch): Starts another agent on a task in a project. Granted by: org lines',
    );
    expect(list).toContain(
      'mcp__hub__read_tools (Library Read Tools): Lists every tool the hub offers with its one-line description and how it is granted. Granted by: attach',
    );
    expect(list).toContain(
      'Bash (Bash): Runs a shell command in the workspace. Granted by: attach',
    );
    expect(list).toMatch(
      /mcp__hub__propose_notes_cleanup \(Propose Notes Cleanup\): .* Granted by: notes cleanup session/,
    );
    for (const name of [
      'mcp__hub__list_library_changes',
      'mcp__hub__read_library_change',
      'mcp__hub__withdraw_library_change',
    ]) {
      expect(list).toMatch(new RegExp(`${name} \\(Library [^)]+\\): .* Granted by: attach`));
    }
  });

  // High tier (authorization: which tools an agent may use). Bug caught: read_library_change named
  // in an agent's stored tool list, by an approved write_agent change, granting nothing because only
  // holding a write or delete tool granted it, so an agent that reads the owner's pending changes
  // without filing any never got the tool.
  test('an agent that names read_library_change and holds no write tool is served it alone', async () => {
    const w = await setUp();
    const reader = await h.newAgent(w.user, {
      name: 'Change Reader',
      tools: ['mcp__hub__read_library_change'],
      projectIds: [w.alpha],
    });
    const run = await startOwn(w.user, reader, w.alpha, 'read a change');
    const served = (run.options.hubTools?.tools ?? []).map(
      (tool: HubToolDefinition) => `mcp__hub__${tool.name}`,
    );
    expect(served).not.toContain('mcp__hub__list_library_changes');
    expect(served).not.toContain('mcp__hub__withdraw_library_change');
    expect(served).toContain('mcp__hub__read_library_change');
    expect((await h.api(w.user, 'GET', `/api/v1/agents/${reader}`)).json.grantedHubTools).toContain(
      'mcp__hub__read_library_change',
    );
  });

  // Medium tier (list_agents). Bug caught: a list that names an agent dispatch_agent refuses (or
  // leaves one out), or offers a project still cloning as one to dispatch into, so a no-project
  // agent picks a projectId that dispatch then refuses; an agent's description left out of its line,
  // or printed as "null" when it has none.
  test('list_agents lists the agents dispatch accepts, with the projects it launches in', async () => {
    const w = await setUp();
    const { default: Project } = await import('../database/models/Project');
    const { delegateReach } = await import('../modules/org/reach');
    const cloning = await Project.create({
      userId: w.user,
      name: 'cloning',
      githubUrl: 'https://github.com/acme/cloning',
      status: 'cloning',
    });
    const attached = async (
      name: string,
      projectIds: Array<number>,
      description: string | null = null,
    ): Promise<void> => {
      const created = await h.api(w.user, 'POST', '/api/v1/agents', {
        ...agentBody(name, ['Read'], projectIds),
        description,
      });
      expect(created.status).toBe(201);
      await line(w.user, w.managerSeat, await seat(w.user, created.json.id as number));
    };
    await attached('Half', [w.alpha, cloning.id], 'Triages incoming bugs');
    await attached('Bare', []);

    const manager = await startOwn(w.user, w.manager, w.alpha, 'list agents');
    const listed = textOf(await toolsOf(manager)('list_agents', {})).split('\n');

    const reach = await delegateReach(w.user, w.manager);
    expect(listed.slice(1).map((entry) => /\(agentId (\d+)\)/.exec(entry)?.[1])).toEqual(
      reach.targets.map((target) => String(target.agentId)),
    );
    const entry = (name: string): string =>
      listed.find((text) => text.startsWith(`- ${name} `)) ?? '';
    expect(entry('Worker')).toEndWith(
      `projects: alpha (projectId ${w.alpha}), beta (projectId ${w.beta})`,
    );
    expect(entry('Half')).toContain(
      `Triages incoming bugs; projects: alpha (projectId ${w.alpha}); not ready, so dispatch_agent refuses them: cloning (projectId ${cloning.id})`,
    );
    expect(entry('Bare')).toContain('dispatch it with no projectId');
    // the turn cap is the hub's one setting, so no entry carries one
    expect(listed.join('\n')).not.toContain('turn cap');
    expect(entry('Bare')).toStartWith(`- Bare (agentId `);
    expect(entry('Bare')).not.toContain('null');
  });
});

describe('find_holders', () => {
  test('Medium: a lead that lacks a tool, MCP server or SSH level finds the agent it may dispatch that has it, from live grants (not a holder out of reach or a revoked grant)', async () => {
    const w = await setUp();
    const { createMcpServer } = await import('../modules/mcp/servers');
    const mcp = await createMcpServer(w.user, {
      name: 'linear',
      url: 'https://mcp.example.com/mcp',
    });
    const make = async (name: string, tools: Array<string>, mcpServerIds: Array<number> = []) => {
      const created = await h.api(w.user, 'POST', '/api/v1/agents', {
        ...agentBody(name, tools, []),
        mcpServerIds,
      });
      expect(created.status).toBe(201);
      return created.json.id as number;
    };
    const tooled = await make('Tooled', ['Read', 'Bash'], [mcp.id]);
    await make('Plain', ['Read']);
    const outside = await make('Outside', ['Read', 'Bash'], [mcp.id]);
    await line(w.user, w.managerSeat, await seat(w.user, tooled));
    expect(
      (
        await h.api(w.user, 'PUT', `/api/v1/agents/${tooled}/ssh-access`, {
          hours: 1,
          level: 'observe',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.api(w.user, 'PUT', `/api/v1/agents/${outside}/ssh-access`, {
          hours: 1,
          level: 'admin',
        })
      ).status,
    ).toBe(200);

    const manager = await startOwn(w.user, w.manager, w.alpha, 'find holders');
    const find = async (input: Record<string, unknown>): Promise<string> =>
      textOf(await toolsOf(manager)('find_holders', input));

    expect(await find({ tool: 'Bash' })).toBe(
      `Agents you may dispatch that have the tool Bash:\n- Tooled (agentId ${tooled})`,
    );
    expect(await find({ tool: 'mcp__hub__dispatch_agent' })).toContain('None of the agents');
    expect(await find({ mcpServer: 'Linear' })).toContain(`- Tooled (agentId ${tooled})`);
    expect(await find({ sshLevel: 'observe' })).toContain(`- Tooled (agentId ${tooled})`);
    expect(await find({ sshLevel: 'admin' })).toContain('None of the agents');
    expect(await find({ tool: 'no_such_tool' })).toContain('No tool named "no_such_tool"');
    expect(await find({ tool: 'Bash', mcpServer: 'linear' })).toContain('exactly one');
    expect(await find({})).toContain('exactly one');

    expect((await h.api(w.user, 'DELETE', `/api/v1/agents/${tooled}/ssh-access`)).status).toBe(200);
    expect(await find({ sshLevel: 'observe' })).toContain('None of the agents');
  });
});

describe('library changes wait for the owner', () => {
  const WRITE_TOOLS = [
    'mcp__hub__delete_agent',
    'mcp__hub__delete_role',
    'mcp__hub__delete_rule',
    'mcp__hub__delete_runbook',
    'mcp__hub__write_agent',
    'mcp__hub__write_org',
    'mcp__hub__write_project',
    'mcp__hub__write_role',
    'mcp__hub__write_rule',
    'mcp__hub__write_runbook',
  ];

  const FIELDS = {
    agent: [
      'name',
      'description',
      'definition',
      'defaultModel',
      'defaultEffort',
      'tools',
      'roleIds',
      'ruleIds',
      'runbookIds',
      'projectIds',
      'mcpServerIds',
      'excludedRuleIds',
      'excludedRunbookIds',
      'defaultWatch',
      'boardScope',
    ],
    rule: ['name', 'description', 'content', 'trigger', 'roleIds', 'projectId'],
    runbook: ['name', 'description', 'content', 'roleIds', 'projectId'],
    role: ['name'],
    project: ['name', 'description'],
  } as const;

  type Kind = keyof typeof FIELDS;

  const PATHS: Record<Kind, string> = {
    agent: 'agents',
    rule: 'rules',
    runbook: 'runbooks',
    role: 'roles',
    project: 'projects',
  };

  // The item's fields a change shows and sets, read over its own REST GET.
  const itemFields = async (
    user: number,
    kind: Kind,
    id: number,
  ): Promise<Record<string, unknown> | number> => {
    const read = await h.api(user, 'GET', `/api/v1/${PATHS[kind]}/${id}`);
    if (read.status !== 200) return read.status;
    return Object.fromEntries(FIELDS[kind].map((field) => [field, read.json[field]]));
  };

  // A session of a further agent of the user's holding the six write tools and the four delete tools.
  const writer = async (w: World, name = 'Writer'): Promise<{ run: Run; call: Call }> => {
    const agentId = await extraAgent(w, name, ['Read', ...WRITE_TOOLS]);
    const run = await startOwn(w.user, agentId, w.alpha, `write as ${name} ${crypto.randomUUID()}`);
    return { run, call: toolsOf(run) };
  };

  const changeId = (result: ToolText): number => {
    const match =
      /^Submitted as change (\d+) for the owner's approval\. It is a new inbox item\. It is held: [^.]*\. You will get a message with the decision\.$/.exec(
        textOf(result),
      );
    if (match?.[1] === undefined) throw new Error(`not submitted: ${textOf(result)}`);
    return Number(match[1]);
  };

  // A reply that merged the proposal into a card already waiting: [the card, the agents it names].
  const folded = (result: ToolText): [number, Array<string>] => {
    const match =
      /^Submitted as change (\d+) for the owner's approval\. It was merged into change (\d+), the one inbox item waiting for this \(written by ([^)]*)\): your fields are on it with your reason beside the others'\. It is held: [^.]*\. You will get a message with the decision\.$/.exec(
        textOf(result),
      );
    if (match?.[1] === undefined || match[1] !== match[2]) {
      throw new Error(`not merged: ${textOf(result)}`);
    }
    return [Number(match[1]), (match[3] ?? '').split(', ')];
  };

  const decide = async (user: number, id: number, how: 'approve' | 'reject', body?: object) =>
    ownerApi(user, 'POST', `/api/v1/library-changes/${id}/${how}`, body);

  const created = async (user: number, kind: Kind, body: object): Promise<number> => {
    const made = await h.api(user, 'POST', `/api/v1/${PATHS[kind]}`, body);
    expect(made.status).toBe(201);
    return made.json.id as number;
  };

  const ruleBody = (name: string, roleIds: Array<number> = []) => ({
    name,
    description: `About ${name}`,
    content: `The ${name} text.`,
    trigger: { by: 'ALWAYS' },
    roleIds,
  });

  // The hub message a decision sends the proposing session, as the run it started reads it.
  const toldOf = async (sessionId: string, words: string): Promise<string> =>
    (
      await until(() =>
        runs.find((run) => run.sessionId === sessionId && run.prompt.includes(words)),
      )
    ).prompt;

  interface ApplyCase {
    kind: Kind;
    tool: string;
    // the item to change, made over REST; none for a create
    existing: ((w: World) => Promise<number>) | null;
    // roles of the owner's the proposal names, made over REST
    roles?: (w: World) => Promise<Array<number>>;
    input: (id: number | null, roles: Array<number>) => Record<string, unknown>;
    // the fields the item has once approved, from those it had (null for a create)
    expected: (
      before: Record<string, unknown> | null,
      w: World,
      roles: Array<number>,
    ) => Record<string, unknown>;
  }

  const roleNamed = async (w: World, name: string): Promise<number> =>
    created(w.user, 'role', { name });

  const applyCases: Array<[string, ApplyCase]> = [
    [
      "a project's description, trimmed, its name kept",
      {
        kind: 'project',
        tool: 'write_project',
        existing: async (w) => Promise.resolve(w.alpha),
        input: (id) => ({ projectId: id, reason: 'agents pick by it', description: '  Billing  ' }),
        expected: (before) => ({ ...before, description: 'Billing' }),
      },
    ],
    [
      "a project's description cleared",
      {
        kind: 'project',
        tool: 'write_project',
        existing: async (w) => {
          const put = await h.api(w.user, 'PUT', `/api/v1/projects/${w.beta}`, {
            name: 'beta',
            description: 'Old',
          });
          expect(put.status).toBe(200);
          return w.beta;
        },
        input: (id) => ({ projectId: id, reason: 'it was wrong', description: '' }),
        expected: (before) => ({ ...before, description: '' }),
      },
    ],
    [
      'a new role',
      {
        kind: 'role',
        tool: 'write_role',
        existing: null,
        input: () => ({ reason: 'reviewers share rules', name: '  Code   reviewers ' }),
        expected: () => ({ name: 'Code reviewers' }),
      },
    ],
    [
      "a role's new name",
      {
        kind: 'role',
        tool: 'write_role',
        existing: async (w) => created(w.user, 'role', { name: 'qa' }),
        input: (id) => ({ roleId: id, reason: 'clearer', name: 'QA' }),
        expected: () => ({ name: 'QA' }),
      },
    ],
    [
      'a new rule',
      {
        kind: 'rule',
        tool: 'write_rule',
        existing: null,
        input: () => ({
          reason: 'docs drift',
          name: 'Docs',
          description: 'Applies when editing docs',
          content: 'Keep docs current.',
          trigger: 'GLOB',
          globs: ['docs/**'],
        }),
        expected: () => ({
          name: 'Docs',
          description: 'Applies when editing docs',
          content: 'Keep docs current.',
          trigger: { by: 'GLOB', globs: ['docs/**'] },
          roleIds: [],
          projectId: null,
        }),
      },
    ],
    [
      "a rule's text, its roles kept",
      {
        kind: 'rule',
        tool: 'write_rule',
        existing: async (w) =>
          created(
            w.user,
            'rule',
            ruleBody('Tone', [await created(w.user, 'role', { name: 'writers' })]),
          ),
        input: (id) => ({ ruleId: id, reason: 'clearer', content: 'Write plainly.' }),
        expected: (before) => ({ ...before, content: 'Write plainly.' }),
      },
    ],
    [
      "a rule's roles alone, the list replaced",
      {
        kind: 'rule',
        tool: 'write_rule',
        existing: async (w) =>
          created(w.user, 'rule', ruleBody('Tone', [await roleNamed(w, 'writers')])),
        roles: async (w) => [await roleNamed(w, 'reviewers'), await roleNamed(w, 'editors')],
        input: (id, roles) => ({ ruleId: id, reason: 'reviewers need it', roleIds: roles }),
        expected: (before, _w, roles) => ({ ...before, roleIds: roles.toSorted((a, b) => a - b) }),
      },
    ],
    [
      'a new runbook with a role',
      {
        kind: 'runbook',
        tool: 'write_runbook',
        existing: null,
        roles: async (w) => [await roleNamed(w, 'shippers')],
        input: (_id, roles) => ({
          reason: 'missing',
          name: 'Ship',
          description: 'How to ship',
          content: '1. Ship',
          roleIds: roles,
        }),
        expected: (_before, _w, roles) => ({
          name: 'Ship',
          description: 'How to ship',
          content: '1. Ship',
          roleIds: roles,
          projectId: null,
        }),
      },
    ],
    [
      "a runbook's description",
      {
        kind: 'runbook',
        tool: 'write_runbook',
        existing: async (w) =>
          created(w.user, 'runbook', { name: 'Deploy', description: 'Old', content: '1. Go' }),
        input: (id) => ({ runbookId: id, reason: 'vague', description: 'How to deploy' }),
        expected: (before) => ({ ...before, description: 'How to deploy' }),
      },
    ],
    [
      'a new agent',
      {
        kind: 'agent',
        tool: 'write_agent',
        existing: null,
        input: () => ({
          reason: 'we need a helper',
          name: 'Helper',
          definition: 'You help.',
          defaultModel: 'haiku',
          defaultEffort: 'low',
          tools: ['Read'],
        }),
        expected: () => ({
          name: 'Helper',
          description: null,
          definition: 'You help.',
          defaultModel: 'haiku',
          defaultEffort: 'low',
          tools: ['Read'],
          roleIds: [],
          ruleIds: [],
          runbookIds: [],
          projectIds: [],
          mcpServerIds: [],
          excludedRuleIds: [],
          excludedRunbookIds: [],
          defaultWatch: 'task',
          boardScope: 'reach',
        }),
      },
    ],
    [
      "an agent's definition, tools and board scope, its projects kept",
      {
        kind: 'agent',
        tool: 'write_agent',
        existing: async (w) => Promise.resolve(w.worker),
        input: (id) => ({
          agentId: id,
          reason: 'sharper',
          definition: 'You are a careful worker.',
          tools: ['Read', 'Grep'],
          boardScope: 'all',
          defaultWatch: 'plan',
        }),
        // Bug caught: a proposal's boardScope or defaultWatch dropped on approval, which would
        // leave the owner approving a widening that never applies.
        expected: (before) => ({
          ...before,
          definition: 'You are a careful worker.',
          tools: ['Grep', 'Read'],
          boardScope: 'all',
          defaultWatch: 'plan',
        }),
      },
    ],
  ];

  // High tier (data integrity: what an approval writes into the library). Bug caught, one row per
  // kind and operation: a proposal applied when the tool is called (before the owner decides);
  // an approval writing other fields than the request's `proposed`, or losing a field the tool left
  // out (a rule's roles, an agent's projects); a rule's or runbook's roleIds not applied, or added
  // to instead of replacing the list; a role created without the name rules its REST create
  // applies, or a rename (in another case) refused as its own name taken; a project's description
  // not trimmed as its REST update trims it, an empty one not clearing it, or its name changed with
  // it; the proposer not told the
  // id the item has once applied, so a new role cannot be used in roleIds; a create not given the
  // defaults the REST create gives; the request not marked approved with what it made, or approved twice, or rejected after
  // its approval applied.
  test.each(applyCases)(
    'approving %s applies exactly the proposed fields, once',
    async (_what, c) => {
      const w = await setUp();
      const { run, call } = await writer(w);
      const targetId = c.existing === null ? null : await c.existing(w);
      const roles = c.roles === undefined ? [] : await c.roles(w);
      const before = targetId === null ? null : await itemFields(w.user, c.kind, targetId);
      const id = changeId(await call(c.tool, c.input(targetId, roles)));

      if (targetId !== null && before !== null) {
        expect(await itemFields(w.user, c.kind, targetId)).toEqual(before);
      }
      const listed = await ownerApi(w.user, 'GET', '/api/v1/library-changes');
      expect(
        listed.json.map((change: { id: number; status: string }) => [change.id, change.status]),
      ).toEqual([[id, 'pending']]);

      const approved = await decide(w.user, id, 'approve');
      expect(approved.status).toBe(200);
      expect([approved.json.status, approved.json.operation]).toEqual([
        'approved',
        targetId === null ? 'create' : 'update',
      ]);
      const expected = c.expected(before as Record<string, unknown> | null, w, roles);
      expect(approved.json.proposed).toEqual(expected);
      expect(await itemFields(w.user, c.kind, approved.json.targetId as number)).toEqual(expected);
      if (targetId !== null) expect(approved.json.targetId).toBe(targetId);
      expect(await toldOf(run.sessionId, `Your change ${id} to ${c.kind}`)).toContain(
        `was approved and applied; it is now ${c.kind} ${approved.json.targetId}.`,
      );

      const again = [await decide(w.user, id, 'approve'), await decide(w.user, id, 'reject')];
      expect(again.map((answer) => answer.status)).toEqual([409, 409]);
      expect((await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json.status).toBe(
        'approved',
      );
    },
  );

  // High tier (permissions: boardAdmin lets an agent assign and edit any card, so no agent may set
  // it, its own included). Bug caught: a proposal that names boardAdmin, on a change to an existing
  // agent or a new one, writing it on approval, which would let an agent grant itself the board admin
  // power through the owner's approve button.
  test.each([
    ['an existing agent', true],
    ['a new agent', false],
  ] as const)('a write_agent proposal for %s never sets boardAdmin', async (_what, existing) => {
    const w = await setUp();
    const { call } = await writer(w);
    const input = existing
      ? { agentId: w.worker, reason: 'more reach', definition: 'You work.', boardAdmin: true }
      : {
          reason: 'we need a helper',
          name: 'Helper',
          definition: 'You help.',
          defaultModel: 'haiku',
          defaultEffort: 'low',
          tools: ['Read'],
          boardAdmin: true,
        };
    const id = changeId(await call('write_agent', input));
    const approved = await decide(w.user, id, 'approve');
    expect(approved.status).toBe(200);
    expect(approved.json.proposed).not.toHaveProperty('boardAdmin');
    const stored = await h.api(w.user, 'GET', `/api/v1/agents/${approved.json.targetId as number}`);
    expect(stored.json.boardAdmin).toBe(false);
  });

  interface RefusalCase {
    // proposes the change and then changes what it stands on; answers the change and how to read
    // the item it is about
    stage: (w: World, call: Call) => Promise<{ id: number; item: () => Promise<unknown> }>;
    // what an approval does: applies it onto the item as it is now, sends the card back to its
    // authors (redo), finds nobody who can redo it (gone), or fails to apply it (error)
    outcome: 'applies' | 'redo' | 'gone' | 'error';
    applyError: string | null;
  }

  const refusalCases: Array<[string, RefusalCase]> = [
    [
      'an org chart the owner changed since',
      {
        stage: async (w, call) => {
          const spare = await extraAgent(w, 'Spare', ['Read']);
          const id = changeId(
            await call('write_org', { reason: 'r', edits: [{ op: 'addSeat', agentId: spare }] }),
          );
          const [drawn] = (await h.api(w.user, 'GET', '/api/v1/org')).json.lines;
          await h.api(w.user, 'DELETE', `/api/v1/org/lines/${drawn.id}`);
          return {
            id,
            item: async () => (await h.api(w.user, 'GET', '/api/v1/org')).json.seats.length,
          };
        },
        outcome: 'applies',
        applyError: null,
      },
    ],
    [
      'a project the owner described since',
      {
        stage: async (w, call) => {
          const id = changeId(
            await call('write_project', { projectId: w.alpha, reason: 'r', description: 'Mine' }),
          );
          await h.api(w.user, 'PUT', `/api/v1/projects/${w.alpha}`, {
            name: 'alpha',
            description: 'Owner',
          });
          return { id, item: async () => itemFields(w.user, 'project', w.alpha) };
        },
        outcome: 'redo',
        applyError: null,
      },
    ],
    [
      'a rule the owner edited since its delete was proposed',
      {
        stage: async (w, call) => {
          const rule = await created(w.user, 'rule', ruleBody('Tone'));
          const id = changeId(await call('delete_rule', { ruleId: rule, reason: 'r' }));
          await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
            ...ruleBody('Tone'),
            content: 'Owner.',
          });
          return { id, item: async () => itemFields(w.user, 'rule', rule) };
        },
        outcome: 'applies',
        applyError: null,
      },
    ],
    [
      'a runbook the owner deleted since its delete was proposed',
      {
        stage: async (w, call) => {
          const book = await created(w.user, 'runbook', {
            name: 'Ship',
            description: 'd',
            content: 'c',
          });
          const id = changeId(await call('delete_runbook', { runbookId: book, reason: 'r' }));
          await h.api(w.user, 'DELETE', `/api/v1/runbooks/${book}`);
          return { id, item: async () => itemFields(w.user, 'runbook', book) };
        },
        outcome: 'gone',
        applyError: null,
      },
    ],
    [
      'a role the owner renamed since',
      {
        stage: async (w, call) => {
          const role = await created(w.user, 'role', { name: 'qa' });
          const id = changeId(
            await call('write_role', { roleId: role, reason: 'r', name: 'Testers' }),
          );
          await h.api(w.user, 'PUT', `/api/v1/roles/${role}`, { name: 'Quality' });
          return { id, item: async () => itemFields(w.user, 'role', role) };
        },
        outcome: 'redo',
        applyError: null,
      },
    ],
    [
      'a new role whose name the owner took since, in another case',
      {
        stage: async (w, call) => {
          const id = changeId(await call('write_role', { reason: 'r', name: 'Reviewers' }));
          await created(w.user, 'role', { name: 'reviewers' });
          return {
            id,
            item: async () =>
              (await h.api(w.user, 'GET', '/api/v1/roles')).json.map(
                (role: { name: string }) => role.name,
              ),
          };
        },
        outcome: 'redo',
        applyError: null,
      },
    ],
    [
      'a rule the owner edited since',
      {
        stage: async (w, call) => {
          const rule = await created(w.user, 'rule', ruleBody('Tone'));
          const id = changeId(
            await call('write_rule', { ruleId: rule, reason: 'r', content: 'Mine.' }),
          );
          await h.api(w.user, 'PUT', `/api/v1/rules/${rule}`, {
            ...ruleBody('Tone'),
            content: 'Owner.',
          });
          return { id, item: async () => itemFields(w.user, 'rule', rule) };
        },
        outcome: 'redo',
        applyError: null,
      },
    ],
    [
      'a rule deleted since',
      {
        stage: async (w, call) => {
          const rule = await created(w.user, 'rule', ruleBody('Tone'));
          const id = changeId(
            await call('write_rule', { ruleId: rule, reason: 'r', content: 'Mine.' }),
          );
          await h.api(w.user, 'DELETE', `/api/v1/rules/${rule}`);
          return { id, item: async () => itemFields(w.user, 'rule', rule) };
        },
        outcome: 'gone',
        applyError: null,
      },
    ],
    [
      'a new runbook whose name the owner took since',
      {
        stage: async (w, call) => {
          const id = changeId(
            await call('write_runbook', {
              reason: 'r',
              name: 'Ship',
              description: 'd',
              content: 'c',
            }),
          );
          await created(w.user, 'runbook', {
            name: 'Ship',
            description: 'Owner',
            content: 'Owner',
          });
          return {
            id,
            item: async () =>
              (await h.api(w.user, 'GET', '/api/v1/runbooks')).json.map(
                (book: { description: string }) => book.description,
              ),
          };
        },
        outcome: 'redo',
        applyError: null,
      },
    ],
    [
      'a new agent whose role was deleted since',
      {
        stage: async (w, call) => {
          const role = await created(w.user, 'role', { name: 'gone' });
          const id = changeId(
            await call('write_agent', {
              reason: 'r',
              name: 'Roled',
              definition: '',
              defaultModel: 'haiku',
              defaultEffort: 'low',
              roleIds: [role],
            }),
          );
          await h.api(w.user, 'DELETE', `/api/v1/roles/${role}`);
          return {
            id,
            item: async () =>
              (await h.api(w.user, 'GET', '/api/v1/agents')).json.filter(
                (agent: { name: string }) => agent.name === 'Roled',
              ).length,
          };
        },
        outcome: 'error',
        applyError: 'No such role',
      },
    ],
  ];

  // High tier (data integrity). Bug caught, one row each: an approval applied over an edit the owner
  // made after the proposal that clashes with it (the item would become something other than the
  // diff the owner read), or one reapplied onto an edit that does not clash dropping either side; a
  // delete applied to the wrong state; an update of a deleted item, or a create over a name the owner
  // now uses, applied or failing the owner's click instead of going back to its authors; a card
  // nobody can redo not offered for dismissing; an apply error that still marks the request approved,
  // leaves half the change behind, or is not recorded for the Inbox.
  test.each(refusalCases)('approving after %s', async (_what, c) => {
    const w = await setUp();
    const { call } = await writer(w);
    const { id, item } = await c.stage(w, call);
    const before = await item();

    const answered = await decide(w.user, id, 'approve');
    const detail = (await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json;
    if (c.outcome === 'applies') {
      expect([answered.status, answered.json.status, detail.status]).toEqual([
        200,
        'approved',
        'approved',
      ]);
      expect(await item()).not.toEqual(before);
      expect((await decide(w.user, id, 'reject')).status).toBe(409);
      return;
    }
    if (c.outcome === 'error') {
      expect(answered.status).toBe(409);
      expect(await item()).toEqual(before);
      expect([detail.status, detail.decidedAt, detail.clash, detail.applyError]).toEqual([
        'pending',
        null,
        null,
        c.applyError,
      ]);
      expect((await decide(w.user, id, 'reject')).json.status).toBe('rejected');
      return;
    }
    // the card goes back to its authors on the same card: the owner's click is answered, not refused
    expect([answered.status, answered.json.status, answered.json.id]).toEqual([200, 'pending', id]);
    expect(await item()).toEqual(before);
    expect([detail.status, detail.decidedAt, detail.applyError]).toEqual(['pending', null, null]);
    expect(detail.clash.redoable).toBe(c.outcome === 'redo');
    expect(detail.clash.beingUpdatedBy).toEqual(c.outcome === 'redo' ? ['Writer'] : []);
    expect((await decide(w.user, id, 'approve')).status).toBe(409);
    expect((await decide(w.user, id, 'reject')).json.status).toBe('rejected');
  });

  // High tier (data integrity). Bug caught: pending requests made before a library field was added
  // (defaultWatch and boardScope) all turn stale, because the item now has fields their stored base
  // lacks, so the owner can neither approve them nor trust the stale flag.
  test('a pending request whose base predates a library field is not stale, and approves', async () => {
    const { sequelize } = await import('../database/models');
    const w = await setUp();
    const { call } = await writer(w);
    const id = changeId(
      await call('write_agent', {
        agentId: w.worker,
        reason: 'sharper',
        definition: 'Be careful.',
      }),
    );
    const stored = await itemFields(w.user, 'agent', w.worker);
    await sequelize.query(
      `UPDATE "libraryChanges"
          SET "base" = "base" - 'defaultWatch' - 'boardScope',
              "proposed" = "proposed" - 'defaultWatch' - 'boardScope'
        WHERE "id" = :id`,
      { replacements: { id } },
    );
    const detail = (await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json;
    expect([detail.stale, 'defaultWatch' in detail.base]).toEqual([false, false]);
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    expect(await itemFields(w.user, 'agent', w.worker)).toEqual({
      ...(stored as object),
      definition: 'Be careful.',
    });
  });

  const foldedCreate = async (w: World) => {
    const [first, second] = [await writer(w, 'First'), await writer(w, 'Second')];
    const earlier = changeId(await first.call('write_runbook', newRunbook));
    folded(await second.call('write_runbook', newRunbook));
    const detail = (await ownerApi(w.user, 'GET', `/api/v1/library-changes/${earlier}`)).json;
    const [proposer, author] =
      detail.proposerSessionId === first.run.sessionId ? [first, second] : [second, first];
    return { id: earlier, proposer: proposer.run.sessionId, author: author.run.sessionId };
  };

  // High tier (data integrity of the owner's decision, card #3799). Bug caught: an applied change
  // that leaves an idle session that wrote to the card unaware, so the lead waiting on its report
  // never hears the owner approved it.
  test('an applied create starts every session that wrote to the card', async () => {
    const w = await setUp();
    const { id, proposer, author } = await foldedCreate(w);
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    for (const sessionId of [proposer, author]) {
      expect(await toldOf(sessionId, `Your change ${id} to runbook Ship`)).toContain(
        'was approved and applied; it is now runbook',
      );
    }
  });

  test('a rejected create starts every session that wrote to the card', async () => {
    const w = await setUp();
    const { id, proposer, author } = await foldedCreate(w);
    expect((await decide(w.user, id, 'reject')).status).toBe(200);
    for (const sessionId of [proposer, author]) {
      expect(await toldOf(sessionId, `Your change ${id} to runbook Ship was rejected`)).toContain(
        'was rejected',
      );
    }
  });

  const startsOf = (sessionId: string, words: string): number =>
    runs.filter((run) => run.sessionId === sessionId && run.prompt.includes(words)).length;

  // High tier (data integrity of the owner's decision and the owner's Pause all, card #3799). Bug
  // caught: an applied update never sent to its idle author, so the lead waiting on its report never
  // heard it; and a decision that starts a run while the owner has paused everything, or that is
  // lost or runs twice when Resume all hands the held message over.
  test('High: an applied update wakes its idle author; under Pause all it is held with no run, then runs once on Resume all', async () => {
    const w = await setUp();
    const awake = await writer(w, 'Awake');
    const paused = await writer(w, 'Paused');
    const rule = await created(w.user, 'rule', ruleBody('Tone'));
    const other = await created(w.user, 'rule', ruleBody('Pace'));
    const awakeId = changeId(
      await awake.call('write_rule', { ruleId: rule, reason: 'clearer', content: 'Plain.' }),
    );
    const pausedId = changeId(
      await paused.call('write_rule', { ruleId: other, reason: 'slower', content: 'Slow.' }),
    );

    expect((await decide(w.user, awakeId, 'approve')).status).toBe(200);
    expect(await toldOf(awake.run.sessionId, `Your change ${awakeId} to rule Tone`)).toContain(
      'was approved and applied',
    );

    const { heldCountOf } = await import('../modules/sessions/turns');
    expect((await h.api(w.user, 'POST', '/api/v1/pause-all/pause')).status).toBe(200);
    expect((await decide(w.user, pausedId, 'approve')).status).toBe(200);
    await until(() => (heldCountOf(w.user) > 0 ? true : undefined));
    const words = `Your change ${pausedId} to rule Pace`;
    expect(startsOf(paused.run.sessionId, words)).toBe(0);

    expect((await h.api(w.user, 'POST', '/api/v1/pause-all/resume')).status).toBe(200);
    expect(await toldOf(paused.run.sessionId, words)).toContain('was approved and applied');
    await until(() => (heldCountOf(w.user) === 0 ? true : undefined));
    expect(startsOf(paused.run.sessionId, words)).toBe(1);
  });

  test('an applied update reaches a session whose run is going, into that run', async () => {
    const w = await setUp();
    const agentId = await extraAgent(w, 'Busy', ['Read', ...WRITE_TOOLS]);
    const gate = `busy${crypto.randomUUID()}`;
    const run = await startOwn(w.user, agentId, w.alpha, `GATE ${gate} write`);
    const rule = await created(w.user, 'rule', ruleBody('Tone'));
    const id = changeId(
      await toolsOf(run)('write_rule', { ruleId: rule, reason: 'clearer', content: 'Plain.' }),
    );
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    const sent = await until(() =>
      run.sent.find((text) => text.includes(`Your change ${id} to rule Tone was approved`)),
    );
    expect(sent).toContain('was approved and applied');
    release(gate);
  });

  // High tier (data integrity). Bug caught: a rejection that applies the change, loses the owner's
  // note or does not tell the proposer with it; a rejected request still listed as pending, or
  // decided a second time.
  test("rejecting applies nothing, keeps the owner's note, tells the proposer, and is final", async () => {
    const w = await setUp();
    const { run, call } = await writer(w);
    const rule = await created(w.user, 'rule', ruleBody('Tone'));
    const before = await itemFields(w.user, 'rule', rule);
    const id = changeId(await call('write_rule', { ruleId: rule, reason: 'r', content: 'Mine.' }));

    const rejected = await decide(w.user, id, 'reject', { note: '  Too terse.  ' });
    expect([rejected.status, rejected.json.status, rejected.json.decisionNote]).toEqual([
      200,
      'rejected',
      'Too terse.',
    ]);
    expect(await itemFields(w.user, 'rule', rule)).toEqual(before);
    expect(await toldOf(run.sessionId, `Your change ${id} to rule Tone was rejected`)).toContain(
      'Too terse.',
    );
    const lists = await Promise.all(
      ['pending', 'decided', 'all'].map(async (status) =>
        (await ownerApi(w.user, 'GET', `/api/v1/library-changes?status=${status}`)).json.map(
          (change: { id: number }) => change.id,
        ),
      ),
    );
    expect(lists).toEqual([[], [id], [id]]);
    expect([
      (await decide(w.user, id, 'approve')).status,
      (await decide(w.user, id, 'reject')).status,
    ]).toEqual([409, 409]);
  });

  // High tier (authorization, one cross-user negative for the resource). Bug caught: another user's
  // request listed, read, approved or rejected, or told apart from a missing one.
  test("another user's request is not found in the list, the detail, an approval or a rejection", async () => {
    const w = await setUp();
    const other = await setUp();
    const { call } = await writer(w);
    const id = changeId(
      await call('write_runbook', { reason: 'r', name: 'Ship', description: 'd', content: 'c' }),
    );
    const answers = await Promise.all([
      ownerApi(other.user, 'GET', '/api/v1/library-changes?status=all'),
      ownerApi(other.user, 'GET', `/api/v1/library-changes/${id}`),
      decide(other.user, id, 'approve'),
      decide(other.user, id, 'reject'),
      ownerApi(other.user, 'GET', '/api/v1/library-changes/999999999'),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 404, 404, 404, 404]);
    expect(answers[0]?.json).toEqual([]);
    expect(answers[1]?.json).toEqual(answers[4]?.json);
    expect((await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json.status).toBe(
      'pending',
    );
  });

  // High tier (untrusted input: what an agent submits). Bug caught, one row each: a proposal the
  // item's own save would refuse (a missing or invalid field, an unknown tool, globs on a rule that
  // is not GLOB, a reason left empty, another user's id among an agent's links or as the item to
  // change, a name the owner already uses (for a role, in any case), another user's role on a
  // rule or runbook, or as the role to rename, or as the project to describe, or as a rule's
  // project, roles on a project rule, a project rule among an agent's exclusions, or a project
  // description on two lines, or an org chart edit the Design page would refuse, another user's
  // agent among its seats, or edits that undo each other) reaching the
  // Inbox, where approving it can only fail; a change that changes nothing (a rule's own roles in
  // another order included) filed for a decision; the refusal not naming what it refused.
  test('a proposal the library would refuse is refused at once and files nothing', async () => {
    const w = await setUp();
    const other = await setUp();
    const { call } = await writer(w);
    const mine = await created(w.user, 'rule', ruleBody('Tone'));
    const theirs = await created(other.user, 'rule', ruleBody('Theirs'));
    const roles = [
      await created(w.user, 'role', { name: 'a' }),
      await created(w.user, 'role', { name: 'b' }),
    ];
    const roled = await created(w.user, 'rule', ruleBody('Roled', roles));
    const projectRule = await created(w.user, 'rule', { ...ruleBody('Here'), projectId: w.alpha });
    const theirRole = await created(other.user, 'role', { name: 'theirs' });
    const rule = { reason: 'r', description: 'd', content: 'c', trigger: 'ALWAYS' };
    const rows: Array<[string, Record<string, unknown>, string]> = [
      [
        'write_rule',
        { reason: 'r', name: 'No text', description: 'd', trigger: 'ALWAYS' },
        'content',
      ],
      ['write_rule', { ...rule, name: 'Globless', trigger: 'GLOB' }, 'trigger.globs'],
      ['write_rule', { ruleId: mine, reason: 'r', globs: ['*.md'] }, 'globs'],
      ['write_rule', { ...rule, name: 'Tone' }, 'name'],
      [
        'write_rule',
        { ruleId: theirs, reason: 'r', content: 'Mine now.' },
        `No such rule: ${theirs}`,
      ],
      ['write_rule', { ruleId: mine, reason: 'r', content: 'The Tone text.' }, 'changes nothing'],
      ['write_rule', { ...rule, name: 'Why', reason: '   ' }, 'reason'],
      ['write_runbook', { reason: 'r', name: ' ', description: 'd', content: 'c' }, 'name'],
      ['write_agent', { agentId: w.worker, reason: 'r', tools: ['Read', 'Teleport'] }, 'tools.1'],
      ['write_agent', { agentId: w.worker, reason: 'r', ruleIds: [theirs] }, 'No such rule'],
      ['write_rule', { ...rule, name: 'There', projectId: other.alpha }, 'No such project'],
      [
        'write_rule',
        { ...rule, name: 'Roled here', projectId: w.alpha, roleIds: [roles[0]] },
        'A project rule takes no roles',
      ],
      [
        'write_agent',
        { agentId: w.worker, reason: 'r', excludedRuleIds: [projectRule] },
        '"Here" belongs to a project',
      ],
      [
        'write_rule',
        { ruleId: mine, reason: 'r', roleIds: [roles[0], theirRole] },
        `roleIds: no such role: ${theirRole}`,
      ],
      [
        'write_runbook',
        { ...rule, name: 'Book', roleIds: [theirRole] },
        `roleIds: no such role: ${theirRole}`,
      ],
      [
        'write_rule',
        { ruleId: roled, reason: 'r', roleIds: roles.toReversed() },
        'changes nothing',
      ],
      ['write_role', { reason: 'r', name: 'A' }, 'name: you already have a role named A'],
      ['write_role', { reason: 'r' }, 'name'],
      [
        'write_role',
        { roleId: theirRole, reason: 'r', name: 'mine' },
        `No such role: ${theirRole}`,
      ],
      ['delete_rule', { ruleId: theirs, reason: 'r' }, `No such rule: ${theirs}`],
      ['delete_agent', { agentId: 999_999_999, reason: 'r' }, 'No such agent: 999999999'],
      ['delete_role', { roleId: theirRole, reason: '  ' }, 'reason'],
      [
        'write_project',
        { projectId: other.alpha, reason: 'r', description: 'Mine now' },
        `No such project: ${other.alpha}`,
      ],
      [
        'write_project',
        { projectId: 999_999_999, reason: 'r', description: 'd' },
        'No such project: 999999999',
      ],
      [
        'write_project',
        { projectId: w.alpha, reason: 'r', description: 'two\nlines' },
        'description',
      ],
      ['write_project', { projectId: w.alpha, reason: 'r', description: '  ' }, 'changes nothing'],
      [
        'write_org',
        {
          reason: 'r',
          edits: [{ op: 'addLine', from: w.worker, to: w.manager, kind: 'delegate' }],
        },
        'Edit 1 (Add a delegate line: Worker → Manager): Manager already delegates to Worker. A line back would point up the chain.',
      ],
      [
        'write_org',
        { reason: 'r', edits: [{ op: 'addSeat', agentId: other.worker }] },
        `agent ${other.worker} is not one of the owner's agents`,
      ],
      [
        'write_org',
        {
          reason: 'r',
          edits: [
            { op: 'addLine', from: w.manager, to: w.worker, kind: 'consult' },
            { op: 'removeLine', from: w.worker, to: w.manager, kind: 'consult' },
          ],
        },
        'These edits change nothing',
      ],
    ];
    for (const [tool, input, named] of rows) {
      const answer = await call(tool, input);
      expect([
        tool,
        named,
        answer.isError,
        textOf(answer).startsWith('Proposal refused: '),
      ]).toEqual([tool, named, true, true]);
      expect(textOf(answer)).toContain(named);
    }
    expect((await ownerApi(w.user, 'GET', '/api/v1/library-changes?status=all')).json).toEqual([]);
  });

  // High tier (a limit on what one agent can file). Bug caught: the cap off by one, counting decided
  // requests or another agent's, refusing at the cap a proposal that folds into a card the agent
  // already wrote to (it adds nothing to wait on), or not lifting once the owner decides one.
  test('one agent may have 25 changes pending, and files more once the owner decides', async () => {
    const w = await setUp();
    const { call } = await writer(w);
    const book = (n: number) => ({
      reason: 'r',
      name: `Book ${n}`,
      description: 'd',
      content: 'c',
    });
    const ids: Array<number> = [];
    for (let n = 1; n <= 25; n += 1) ids.push(changeId(await call('write_runbook', book(n))));
    const over = await call('write_runbook', book(26));
    expect([over.isError, textOf(over)]).toEqual([
      true,
      "Proposal refused: You already have 25 changes waiting for the owner's decision, the most one agent may have. Wait for the owner to decide on them before you propose more.",
    ]);
    // the agent's own revision replaces its card: the count stays at 25, so it is not refused
    const revision = await call('write_runbook', { ...book(1), content: 'c again' });
    expect(textOf(revision)).toMatch(
      new RegExp(
        `^Submitted as change \\d+ for the owner's approval\\. It replaced change ${ids[0]},`,
      ),
    );
    expect((await call('write_runbook', book(26))).isError).toBe(true);
    const second = await writer(w, 'Second writer');
    changeId(await second.call('write_runbook', book(27)));
    await decide(w.user, ids[1] ?? 0, 'reject');
    changeId(await call('write_runbook', book(26)));
  });

  interface DeleteCase {
    kind: Kind;
    // makes the item to delete, and anything its impact should show; answers the item's id and
    // the impact the request reads with
    stage: (w: World) => Promise<{ id: number; name: string; impact: object }>;
  }

  const deleteCases: Array<[string, DeleteCase]> = [
    [
      'an agent',
      {
        kind: 'agent',
        stage: async (w) =>
          Promise.resolve({ id: w.worker, name: 'Worker', impact: { kind: 'agent', live: false } }),
      },
    ],
    [
      'a rule an agent gets',
      {
        kind: 'rule',
        stage: async (w) => {
          const rule = await created(w.user, 'rule', ruleBody('Tone'));
          await created(w.user, 'agent', { ...agentBody('Reader', ['Read'], []), ruleIds: [rule] });
          return { id: rule, name: 'Tone', impact: { kind: 'rule', agentCount: 1 } };
        },
      },
    ],
    [
      'a runbook no agent gets',
      {
        kind: 'runbook',
        stage: async (w) => ({
          id: await created(w.user, 'runbook', { name: 'Ship', description: 'd', content: 'c' }),
          name: 'Ship',
          impact: { kind: 'runbook', agentCount: 0 },
        }),
      },
    ],
    [
      'a role an agent gets a rule through',
      {
        kind: 'role',
        stage: async (w) => {
          const role = await created(w.user, 'role', { name: 'writers' });
          const rule = await created(w.user, 'rule', ruleBody('Plain', [role]));
          const agent = await created(w.user, 'agent', {
            ...agentBody('Scribe', ['Read'], []),
            roleIds: [role],
          });
          return {
            id: role,
            name: 'writers',
            impact: {
              kind: 'role',
              role: { id: role, name: 'writers' },
              agents: [
                {
                  agent: { id: agent, name: 'Scribe' },
                  lostRules: [expect.objectContaining({ id: rule, name: 'Plain' })],
                  lostRunbooks: [],
                  delta: expect.anything(),
                },
              ],
            },
          };
        },
      },
    ],
  ];

  // High tier (destroys data). Bug caught, one row per kind: a delete carried out when the tool is
  // called, or by a rejection; the Inbox not shown what it takes away (a live agent, the agents that
  // lose a rule or a runbook, each agent's losses with a role); an approval that leaves the item,
  // or deletes it outside the decision so the request still reads pending; the proposer not told,
  // or told an id for an item that no longer exists.
  test.each(deleteCases)(
    'a delete of %s waits for the owner, and only an approval deletes it',
    async (_what, c) => {
      const w = await setUp();
      const { run, call } = await writer(w);
      const { id: itemId, name, impact } = await c.stage(w);
      const propose = async (): Promise<number> =>
        changeId(await call(`delete_${c.kind}`, { [`${c.kind}Id`]: itemId, reason: 'unused' }));

      const rejected = await propose();
      expect((await decide(w.user, rejected, 'reject')).json.status).toBe('rejected');
      expect(typeof (await itemFields(w.user, c.kind, itemId))).toBe('object');

      const id = await propose();
      const waiting = (await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json;
      expect([waiting.operation, waiting.changedFields, waiting.stale]).toEqual([
        'delete',
        [],
        false,
      ]);
      expect(waiting.impact).toEqual(impact);

      const approved = await decide(w.user, id, 'approve');
      expect([approved.status, approved.json.status, approved.json.impact]).toEqual([
        200,
        'approved',
        null,
      ]);
      expect(await itemFields(w.user, c.kind, itemId)).toBe(404);
      expect(
        await toldOf(run.sessionId, `Your change ${id} to ${c.kind} ${name} was approved`),
      ).toContain(`was approved and applied; the ${c.kind} is deleted and no longer exists.`);
    },
  );

  interface FoldWorld {
    first: Call;
    second: Call;
    rule: number;
    otherRule: number;
    // an agent of the user's with no seat yet
    spare: number;
  }

  interface FoldCase {
    earlier: (r: FoldWorld) => [Call, string, Record<string, unknown>];
    later: (r: FoldWorld) => [Call, string, Record<string, unknown>];
    // the agents the card names after the later proposal, null when it is a card of its own
    foldsWith: Array<string> | null;
    // the card's changedFields after the later proposal: its diff is against the item, not the
    // earlier proposal
    changed: Array<string>;
  }

  const newRunbook = { reason: 'r', name: 'Ship', description: 'How to ship', content: '1. Go' };

  const foldCases: Array<[string, FoldCase]> = [
    [
      'another agent, the org chart again',
      {
        earlier: (r) => [
          r.first,
          'write_org',
          { reason: 'r', edits: [{ op: 'addSeat', agentId: r.spare }] },
        ],
        later: (r) => [
          r.second,
          'write_org',
          {
            reason: 'r',
            edits: [
              { op: 'addSeat', agentId: r.spare },
              { op: 'addOwnerLine', agentId: r.spare },
            ],
          },
        ],
        foldsWith: ['First', 'Second'],
        changed: ['addSeat', 'addOwnerLine'],
      },
    ],
    [
      'two agents, the org chart',
      {
        earlier: (r) => [
          r.first,
          'write_org',
          { reason: 'r', edits: [{ op: 'addSeat', agentId: r.spare }] },
        ],
        later: (r) => [
          r.second,
          'write_org',
          { reason: 'r', edits: [{ op: 'addOwnerLine', agentId: r.spare }] },
        ],
        foldsWith: ['First', 'Second'],
        changed: ['addSeat', 'addOwnerLine'],
      },
    ],
    [
      'the same agent, a delete of the same rule',
      {
        earlier: (r) => [r.first, 'delete_rule', { ruleId: r.rule, reason: 'r' }],
        later: (r) => [r.first, 'delete_rule', { ruleId: r.rule, reason: 'still' }],
        foldsWith: ['First'],
        changed: [],
      },
    ],
    [
      'two agents, a delete of the same rule',
      {
        earlier: (r) => [r.first, 'delete_rule', { ruleId: r.rule, reason: 'r' }],
        later: (r) => [r.second, 'delete_rule', { ruleId: r.rule, reason: 'me too' }],
        foldsWith: ['First', 'Second'],
        changed: [],
      },
    ],
    [
      'the same agent, a change and then a delete of one rule',
      {
        earlier: (r) => [r.first, 'write_rule', { ruleId: r.rule, reason: 'r', content: 'First.' }],
        later: (r) => [r.first, 'delete_rule', { ruleId: r.rule, reason: 'r' }],
        foldsWith: null,
        changed: [],
      },
    ],
    [
      'another agent, the same rule again',
      {
        earlier: (r) => [r.first, 'write_rule', { ruleId: r.rule, reason: 'r', content: 'First.' }],
        later: (r) => [
          r.second,
          'write_rule',
          { ruleId: r.rule, reason: 'r', description: 'Applies always' },
        ],
        foldsWith: ['First', 'Second'],
        changed: ['description', 'content'],
      },
    ],
    [
      'another agent, a new runbook of the same name',
      {
        earlier: (r) => [r.first, 'write_runbook', newRunbook],
        later: (r) => [r.second, 'write_runbook', newRunbook],
        foldsWith: ['First', 'Second'],
        changed: ['name', 'description', 'content', 'roleIds', 'projectId'],
      },
    ],
    [
      'another agent, the same rule, a field the first left alone',
      {
        earlier: (r) => [r.first, 'write_rule', { ruleId: r.rule, reason: 'r', content: 'First.' }],
        later: (r) => [
          r.second,
          'write_rule',
          { ruleId: r.rule, reason: 'r', description: 'Applies always' },
        ],
        foldsWith: ['First', 'Second'],
        changed: ['description', 'content'],
      },
    ],
    [
      'the same agent, another rule',
      {
        earlier: (r) => [r.first, 'write_rule', { ruleId: r.rule, reason: 'r', content: 'First.' }],
        later: (r) => [
          r.first,
          'write_rule',
          { ruleId: r.otherRule, reason: 'r', content: 'Second.' },
        ],
        foldsWith: null,
        changed: ['content'],
      },
    ],
    [
      'the same agent, a new rule and a new runbook of one name',
      {
        earlier: (r) => [r.first, 'write_runbook', newRunbook],
        later: (r) => [
          r.first,
          'write_rule',
          { ...newRunbook, trigger: 'ALWAYS', content: 'Ship it.' },
        ],
        foldsWith: null,
        changed: ['name', 'description', 'content', 'trigger', 'roleIds', 'projectId'],
      },
    ],
  ];

  // High tier (data integrity: what waits for the owner). Bug caught, one row each: a second
  // proposal for the same item (a rule by id, a create by name, a delete, the org chart), from the
  // same agent or another, leaving two items in the Inbox or replacing the first one's fields instead of
  // adding to them; one for another item, of another kind or another operation swallowing the first;
  // a card not naming everyone who wrote to it; the card not pushed to the owner's clients again;
  // the card diffed against the earlier proposal instead of the item as it is.
  test.each(foldCases)('proposing again: %s', async (_what, c) => {
    const w = await setUp();
    const [first, second] = [await writer(w, 'First'), await writer(w, 'Second')];
    const r: FoldWorld = {
      first: first.call,
      second: second.call,
      rule: await created(w.user, 'rule', ruleBody('Tone')),
      otherRule: await created(w.user, 'rule', ruleBody('Mood')),
      spare: await extraAgent(w, 'Spare', ['Read']),
    };
    const socket = h.connect(w.user);
    await socket.opened;
    const [earlierCall, earlierTool, earlierInput] = c.earlier(r);
    const earlier = changeId(await earlierCall(earlierTool, earlierInput));
    const [laterCall, laterTool, laterInput] = c.later(r);
    const reply = await laterCall(laterTool, laterInput);
    const read = async (id: number) =>
      (await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json;
    const ids = async (status: string) =>
      (await ownerApi(w.user, 'GET', `/api/v1/library-changes?status=${status}`)).json.map(
        (change: { id: number }) => change.id,
      );
    if (c.foldsWith === null) {
      const newer = changeId(reply);
      const [old, fresh] = [await read(earlier), await read(newer)];
      expect([old.status, old.replacedById, fresh.status, fresh.changedFields]).toEqual([
        'pending',
        null,
        'pending',
        c.changed,
      ]);
      if (fresh.operation === 'update') expect(fresh.base).toEqual(fresh.current);
      expect([await ids('pending'), await ids('decided')]).toEqual([[newer, earlier], []]);
      await socket.close();
      return;
    }
    const [card, names] = folded(reply);
    expect([card, names]).toEqual([earlier, c.foldsWith]);
    const detail = await read(earlier);
    expect([detail.status, detail.changedFields]).toEqual(['pending', c.changed]);
    expect(detail.authors.map((author: { agentName: string }) => author.agentName)).toHaveLength(2);
    if (detail.operation === 'update') expect(detail.base).toEqual(detail.current);
    expect([await ids('pending'), await ids('decided')]).toEqual([[earlier], []]);
    const pushed = await until(() => {
      const rows = socket.received
        .filter((m: { kind?: string }) => m.kind === 'libraryChange')
        .map((m: { row: { id: number; status: string } }) => `${m.row.id} ${m.row.status}`);
      return rows.length >= 2 ? rows : undefined;
    });
    expect(pushed).toEqual([`${earlier} pending`, `${earlier} pending`]);
    await socket.close();
  });

  // Medium tier (the write tools' flow, through the hub tool path and the REST layer). Bug caught: a
  // write_rule call that changes the rule before the owner approves; the request not reaching the
  // owner's open clients as a rowUpdated, or its decision not pushed with the rule's new row; the
  // proposer not told the outcome.
  // High tier (the approval-gated path into who may dispatch whom). Bug caught: a write_org call
  // that changes the chart before the owner approves; the request not one Org chart item counting
  // its edits; an approval that applies part of the batch or applies it out of order (the line to a
  // seat before the seat); the new chart not pushed to the owner's open clients, so an open Org page
  // keeps the old one; the hub tools a new line grants not the ones its agent now has; the proposer
  // not told.
  test('write_org files one request; approving it applies every edit, pushes the chart and tells the proposer', async () => {
    const w = await setUp();
    const { run, call } = await writer(w);
    const reviewer = await extraAgent(w, 'Reviewer', ['Read']);
    const chartNow = async () => (await h.api(w.user, 'GET', '/api/v1/org')).json;
    const before = await chartNow();
    const id = changeId(
      await call('write_org', {
        reason: 'reviews are their own step',
        edits: [
          { op: 'addSeat', agentId: reviewer },
          { op: 'addLine', from: w.manager, to: reviewer, kind: 'delegate' },
          {
            op: 'changeLineKind',
            from: w.manager,
            to: w.worker,
            kind: 'delegate',
            newKind: 'consult',
          },
        ],
      }),
    );
    expect(await chartNow()).toEqual(before);
    const [entry] = (await ownerApi(w.user, 'GET', '/api/v1/library-changes')).json;
    expect([entry.id, entry.kind, entry.targetName, entry.changedFields]).toEqual([
      id,
      'org',
      'Org chart',
      ['addSeat', 'addLine', 'changeLineKind'],
    ]);

    const socket = h.connect(w.user);
    await socket.opened;
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    const after = await chartNow();
    const seatOf = (agentId: number): number | undefined =>
      after.seats.find((placed: { agentId: number }) => placed.agentId === agentId)?.id;
    const ends = (lines: Array<{ fromSeatId: number; toSeatId: number; kind: string }>) =>
      lines.map(({ fromSeatId, toSeatId, kind }) => `${fromSeatId}>${toSeatId} ${kind}`).toSorted();
    expect(ends(after.lines)).toEqual(
      [
        `${seatOf(w.manager)}>${seatOf(w.worker)} consult`,
        `${seatOf(w.manager)}>${seatOf(reviewer)} delegate`,
      ].toSorted(),
    );
    const pushed = await until(() =>
      socket.received.find((message: { kind?: string }) => message.kind === 'orgChart'),
    );
    expect(pushed.row).toEqual(after);
    expect((await h.api(w.user, 'GET', `/api/v1/agents/${reviewer}`)).json.grantedHubTools).toEqual(
      ['mcp__hub__ask_agent', ...alwaysOnHubTools].toSorted(),
    );
    expect(await toldOf(run.sessionId, `Your change ${id} to the org chart`)).toContain(
      'was approved and applied. This message is from the hub',
    );
    await socket.close();
  });

  // Medium tier (group edits through the same approval path). Bug caught: a group edit that is not
  // applied with the rest of the request or out of order (assigning to a group added in the same
  // request), an unknown group name accepted at proposal, or the pushed chart without the groups.
  test('write_org group edits are applied on approval, in order, and pushed with the chart', async () => {
    const w = await setUp();
    const { call } = await writer(w);
    const chartNow = async () => (await h.api(w.user, 'GET', '/api/v1/org')).json;
    const refused = await call('write_org', {
      reason: 'r',
      edits: [{ op: 'assignSeatsToGroup', agentIds: [w.worker], group: 'Gaming' }],
    });
    expect([refused.isError, textOf(refused)]).toEqual([
      true,
      'Proposal refused: Edit 1 (Put Worker in the group "Gaming"): there is no group "Gaming". Add it with an addGroup edit before this one. There are no groups.',
    ]);

    const id = changeId(
      await call('write_org', {
        reason: 'group the pair',
        edits: [
          { op: 'addGroup', name: 'Gaming' },
          { op: 'assignSeatsToGroup', agentIds: [w.manager, w.worker], group: 'gaming' },
          { op: 'renameGroup', name: 'GAMING', newName: 'Software' },
        ],
      }),
    );
    expect((await chartNow()).groups).toEqual([]);
    const socket = h.connect(w.user);
    await socket.opened;
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    const after = await chartNow();
    expect(after.groups).toMatchObject([{ name: 'Software' }]);
    expect(
      after.seats.map((seat: { agentId: number; groupId: number | null }) => [
        seat.agentId,
        seat.groupId,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [w.manager, after.groups[0].id],
        [w.worker, after.groups[0].id],
      ]),
    );
    const pushed = await until(() =>
      socket.received.find((message: { kind?: string }) => message.kind === 'orgChart'),
    );
    expect(pushed.row).toEqual(after);
    await socket.close();
  });

  // High tier (authorization: an approved edit changes what agents may use). Bug caught: an approved
  // group delete or seat removal that takes the projects of a group from agents and leaves an open
  // client showing them, because no agent row was pushed after the commit.
  test("write_org edits that take a group's projects away push the changed agents' rows", async () => {
    const w = await setUp();
    const { call } = await writer(w);
    const gamma = (await h.newHubProject(w.user, 'gamma org push')).id;
    const group = (await h.api(w.user, 'POST', '/api/v1/org/groups', { name: 'Gaming' })).json
      .id as number;
    await h.api(w.user, 'PUT', '/api/v1/org/groups/projects', {
      groupIds: [group],
      changes: { projects: { add: [gamma], remove: [] } },
    });
    await h.api(w.user, 'POST', '/api/v1/org/groups/assign', {
      seatIds: [w.workerSeat, w.managerSeat],
      groupId: group,
    });
    const socket = h.connect(w.user);
    await socket.opened;
    const id = changeId(
      await call('write_org', {
        reason: 'retire the group and a seat',
        edits: [
          { op: 'removeSeat', agentId: w.worker },
          { op: 'removeGroup', name: 'Gaming' },
        ],
      }),
    );
    expect((await decide(w.user, id, 'approve')).status).toBe(200);
    const rowOf = async (agentId: number) =>
      until(() =>
        socket.received.find(
          (message: { kind?: string; row?: { id: number; groupProjects: Array<unknown> } }) =>
            message.kind === 'agent' &&
            message.row?.id === agentId &&
            message.row.groupProjects.length === 0,
        ),
      );
    expect((await rowOf(w.worker)).row.groupProjects).toEqual([]);
    expect((await rowOf(w.manager)).row.groupProjects).toEqual([]);
    await socket.close();
  });

  test('write_rule files a pending change, and the approval applies it and tells the proposer', async () => {
    const w = await setUp();
    const { run, call } = await writer(w);
    const rule = await created(w.user, 'rule', ruleBody('Tone'));
    const socket = h.connect(w.user);
    await socket.opened;

    const id = changeId(
      await call('write_rule', { ruleId: rule, reason: 'clearer', content: 'Write plainly.' }),
    );
    const pending = (await ownerApi(w.user, 'GET', '/api/v1/library-changes')).json;
    expect(
      pending.map((change: LibraryChangeEntry) => [
        change.id,
        change.kind,
        change.operation,
        change.targetName,
        change.proposerAgentName,
        change.proposerSessionId,
        change.reason,
        change.changedFields,
      ]),
    ).toEqual([[id, 'rule', 'update', 'Tone', 'Writer', run.sessionId, 'clearer', ['content']]]);
    expect((await h.api(w.user, 'GET', `/api/v1/rules/${rule}`)).json.content).toBe(
      'The Tone text.',
    );

    const approved = await decide(w.user, id, 'approve');
    expect([approved.status, approved.json.stale, approved.json.current.content]).toEqual([
      200,
      false,
      'Write plainly.',
    ]);
    expect((await h.api(w.user, 'GET', `/api/v1/rules/${rule}`)).json.content).toBe(
      'Write plainly.',
    );
    expect(
      await toldOf(
        run.sessionId,
        `Your change ${id} to rule Tone was approved and applied; it is now rule ${rule}.`,
      ),
    ).toStartWith('<hub-message>');
    const pushed = await until(() => {
      const rows = socket.received.filter((m: { type: string }) => m.type === 'rowUpdated');
      const changes = rows
        .filter((m: { kind: string }) => m.kind === 'libraryChange')
        .map((m: { row: { status: string } }) => m.row.status);
      const ruleRow = rows.find(
        (m: { kind: string; row: { id: number } }) => m.kind === 'rule' && m.row.id === rule,
      );
      return changes.length === 2 && ruleRow !== undefined
        ? [changes, ruleRow.row.content]
        : undefined;
    });
    expect(pushed).toEqual([['pending', 'approved'], 'Write plainly.']);
    await socket.close();
  });

  // High tier (authorization and data integrity). Bug caught: an agent seeing or withdrawing a
  // request another agent filed, a withdrawal leaving the request approvable in the owner's Inbox,
  // a decided request being withdrawn after the fact, and the owner's Undo reviving a withdrawn
  // Library change.
  test('an agent lists, reads and withdraws its own change, which the owner can then no longer approve, and no other agent can withdraw it', async () => {
    const w = await setUp();
    const mine = await writer(w, 'Mine');
    const other = await writer(w, 'Other');
    const rule = await created(w.user, 'rule', ruleBody('Tone'));
    const id = changeId(
      await mine.call('write_rule', { ruleId: rule, reason: 'clearer', content: 'Write plainly.' }),
    );

    const listed = textOf(await mine.call('list_library_changes', {}));
    expect(listed).toContain(
      `- change ${id}: rule update "Tone" (id ${rule}); pending, held (not in the owner's Inbox yet); filed `,
    );
    expect(textOf(await other.call('list_library_changes', { status: 'all' }))).toBe(
      'You have no all Library change requests.',
    );
    const read = textOf(await mine.call('read_library_change', { changeId: id }));
    expect(read).toContain('Status: pending');
    expect(read).toContain('Reason: clearer');
    expect(read).toContain('"content": "Write plainly."');

    // another agent's pending request can be read, never withdrawn; a missing one is refused
    expect(textOf(await other.call('read_library_change', { changeId: id }))).toContain(
      '"content": "Write plainly."',
    );
    const refused = await other.call('withdraw_library_change', { changeId: id });
    expect([refused.isError, textOf(refused)]).toEqual([
      true,
      expect.stringContaining(`Change ${id} was proposed by another agent`),
    ]);
    const missing = await mine.call('withdraw_library_change', { changeId: id + 1000 });
    expect([missing.isError, textOf(missing)]).toEqual([
      true,
      `Could not withdraw the change: No such change ${id + 1000}`,
    ]);
    expect((await ownerApi(w.user, 'GET', `/api/v1/library-changes/${id}`)).json.status).toBe(
      'pending',
    );

    const withdrawn = await mine.call('withdraw_library_change', { changeId: id });
    expect(textOf(withdrawn)).toStartWith(`Withdrew change ${id} (rule update "Tone"`);
    expect((await ownerApi(w.user, 'GET', '/api/v1/library-changes')).json).toEqual([]);
    const decided = (await ownerApi(w.user, 'GET', '/api/v1/library-changes?status=decided')).json;
    expect(
      decided.map((change: LibraryChangeEntry) => [change.id, change.status, change.decisionNote]),
    ).toEqual([[id, 'withdrawn', 'Withdrawn by the agent that proposed it.']]);
    const approval = await decide(w.user, id, 'approve');
    expect([approval.status, approval.json.error ?? approval.json.message]).toEqual([
      409,
      `Change ${id} was withdrawn already.`,
    ]);
    expect((await h.api(w.user, 'GET', `/api/v1/rules/${rule}`)).json.content).toBe(
      'The Tone text.',
    );

    // the decided ones stay readable, and a decided one cannot be withdrawn
    expect(textOf(await mine.call('list_library_changes', {}))).toBe(
      'You have no pending Library change requests.',
    );
    expect(textOf(await mine.call('list_library_changes', { status: 'decided' }))).toContain(
      `change ${id}: rule update "Tone" (id ${rule}); withdrawn at `,
    );
    expect(textOf(await mine.call('read_library_change', { changeId: id }))).toContain(
      "Owner's note: Withdrawn by the agent that proposed it.",
    );
    const again = await mine.call('withdraw_library_change', { changeId: id });
    expect([again.isError, textOf(again)]).toEqual([
      true,
      `Could not withdraw the change: Change ${id} was withdrawn already.`,
    ]);
    // the owner's Undo is for a withdrawn SSH access request only: it must not revive this one
    const undo = await ownerApi(w.user, 'POST', `/api/v1/library-changes/${id}/restore`);
    expect([undo.status, undo.json.error ?? undo.json.message]).toEqual([
      409,
      expect.stringContaining(`Change ${id} is withdrawn`),
    ]);
    expect((await ownerApi(w.user, 'GET', '/api/v1/library-changes')).json).toEqual([]);
    const second = changeId(
      await mine.call('write_rule', { ruleId: rule, reason: 'again', content: 'Plainly.' }),
    );
    expect((await decide(w.user, second, 'approve')).status).toBe(200);
    const approved = await mine.call('withdraw_library_change', { changeId: second });
    expect([approved.isError, textOf(approved)]).toEqual([
      true,
      `Could not withdraw the change: Change ${second} was approved already.`,
    ]);
    expect((await h.api(w.user, 'GET', `/api/v1/rules/${rule}`)).json.content).toBe('Plainly.');
  });
});

describe('how many sessions of one seat may run at once', () => {
  // High tier (a limit on spend). Bug caught: the seat's cap ignored, off by one (refusing at one
  // below the cap or allowing one over), not counting the sessions the owner started of it, two
  // dispatches at once both taking the last place, a message into a running session counted as a
  // new run, or the cap kept after the owner cleared it.
  test('refuses a dispatch at the cap, counts every running session of the seat, and races fairly', async () => {
    const w = await setUp();
    await h.api(w.user, 'PATCH', `/api/v1/org/seats/${w.workerSeat}`, { maxRunning: 3 });
    await startOwn(w.user, w.worker, w.alpha, 'GATE seat-o owner’s own');
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE seat-m manage');
    const call = toolsOf(manager);
    const first = dispatched(
      await call('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE seat-1',
      }),
    );
    // one place left, two dispatches at once: exactly one takes it
    const raced = await Promise.all(
      ['GATE seat-2', 'GATE seat-3'].map(async (text) =>
        textOf(await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text })),
      ),
    );
    expect(raced.filter((answer) => answer.startsWith('sessionId: '))).toHaveLength(1);
    expect(raced.filter((answer) => answer.startsWith('Dispatch refused: '))).toEqual([
      'Dispatch refused: 3 sessions of Worker are already running, the most its seat in the org chart allows at once (3). Wait for one to finish, then dispatch again.',
    ]);
    // a message into a running session starts nothing, so the cap does not apply
    expect(textOf(await call('dispatch_agent', { sessionId: first, text: 'more' }))).toBe(
      `sessionId: ${first}`,
    );

    await h.api(w.user, 'PATCH', `/api/v1/org/seats/${w.workerSeat}`, { maxRunning: null });
    dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE seat-4' }),
    );
    for (const gate of ['seat-1', 'seat-2', 'seat-3', 'seat-4', 'seat-m', 'seat-o']) {
      release(gate);
    }
  });
});

describe('how many sessions one user may run at once', () => {
  // High tier (a limit on one user's spend). Bug caught: the limit ignored, counted across all
  // users instead of per user, fixed in code rather than read from the setting, or counting a
  // message into a session that is already running as a new run.
  test('refuses a dispatch at the stored limit, per user', async () => {
    const w = await setUp();
    const other = await setUp();
    await startOwn(other.user, other.worker, other.alpha, 'GATE cap-o busy elsewhere');
    await updateHubSettings({ maxRunningSessions: 2 });
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE cap-m manage');
    const call = toolsOf(manager);
    const first = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.alpha, text: 'GATE cap-1' }),
    );
    const refused = await call('dispatch_agent', {
      agentId: w.worker,
      projectId: w.beta,
      text: 'GATE cap-2',
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('2 of your agents are already running');
    // a message into a running session starts nothing, so the limit does not apply
    expect(textOf(await call('dispatch_agent', { sessionId: first, text: 'more' }))).toBe(
      `sessionId: ${first}`,
    );

    await updateHubSettings({ maxRunningSessions: 3 });
    dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE cap-2' }),
    );
    for (const gate of ['cap-1', 'cap-2', 'cap-m', 'cap-o']) release(gate);
  });
});

describe('a dispatched agent started in a worktree of its own', () => {
  // The manager of setUp, a coder it delegates to on a project on the hub's layout (its hub
  // repository with one commit on main), and the manager's run.
  const worktreeWorld = async (
    gate: string,
  ): Promise<{ w: World; coder: number; gamma: number; call: Call }> => {
    const w = await setUp();
    const gamma = (await h.newHubProject(w.user, `gamma ${gate}`)).id;
    const coder = await h.newAgent(w.user, { name: 'Coder', tools: ['Read'], projectIds: [gamma] });
    await line(w.user, w.managerSeat, await seat(w.user, coder));
    const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${gate}`);
    return { w, coder, gamma, call: toolsOf(manager) };
  };

  const worktreeRows = async (
    projectId: number,
  ): Promise<Array<{ branch: string; status: string }>> => {
    const { default: Worktree } = await import('../database/models/Worktree');
    return (await Worktree.findAll({ where: { projectId } })).map(({ branch, status }) => ({
      branch,
      status,
    }));
  };

  // High tier (what a child may write). Bug caught: the child's first turn run in the read-only
  // shared folder (no worktree yet, or one made after the turn's options were built), the worktree
  // made for the dispatcher's session instead of the child's, or the child not told where it is.
  test('the hub makes the worktree before the first turn, and the turn runs in it, writable', async () => {
    const { coder, gamma, call } = await worktreeWorld('wt-ok');
    const child = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE wt-child build it',
        worktree: { branch: 'feat/child' },
      }),
    );
    const { default: Worktree } = await import('../database/models/Worktree');
    const { repoPath } = await import('../modules/worktrees/paths');
    const row = await Worktree.findOne({ where: { sessionId: child } });
    const run = await until(() => runs.find((candidate) => candidate.sessionId === child));
    expect([row?.branch, row?.baseBranch, run.options.cwd, run.options.gitDir]).toEqual([
      'feat/child',
      'main',
      row?.path,
      repoPath(gamma),
    ]);
    expect(run.options.readOnlyProject).toBeUndefined();
    expect(run.prompt).toContain('Your worktree on the branch feat/child (from main) is ready');
    for (const gate of ['wt-child', 'wt-ok']) release(gate);
  });

  // High tier. Bug caught: a refused worktree leaving the child's session row behind (a session
  // with no worktree that the dispatcher never got an id for), the worktree limits and name
  // refusals skipped for a child, or a dispatch at the running cap making a worktree before it is
  // refused.
  test.each<[string, string, string]>([
    ['the default branch', 'main', 'that is the default branch'],
    ['a branch another session’s worktree is on', 'feat/taken', 'already checked out'],
    ['a dispatch at the running cap', 'feat/capped', 'already running'],
  ])('%s is refused with the reason and leaves no child behind', async (name, branch, why) => {
    const gate = `wt-no-${branch.replace('/', '-')}`;
    const { w, coder, gamma, call } = await worktreeWorld(gate);
    if (branch === 'feat/taken') {
      dispatched(
        await call('dispatch_agent', {
          agentId: coder,
          projectId: gamma,
          text: 'GATE wt-holder',
          worktree: { branch },
        }),
      );
    }
    if (branch === 'feat/capped') await updateHubSettings({ maxRunningSessions: 1 });
    const { default: Session } = await import('../database/models/Session');
    const before = await Session.count({ where: { userId: w.user, agentId: coder } });
    const rows = await worktreeRows(gamma);
    const refused = await call('dispatch_agent', {
      agentId: coder,
      projectId: gamma,
      text: `GATE wt-refused ${name}`,
      worktree: { branch },
    });
    expect([refused.isError, textOf(refused)]).toEqual([true, expect.stringContaining(why)]);
    expect(await Session.count({ where: { userId: w.user, agentId: coder } })).toBe(before);
    expect(await worktreeRows(gamma)).toEqual(rows);
    for (const open of [gate, 'wt-holder']) release(open);
  });
});

describe('a replacement dispatch taking over the worktree of the session it replaces', () => {
  // The manager of setUp and a coder on two projects on the hub's layout (gamma and delta).
  const handoffWorld = async (
    gate: string,
  ): Promise<{ w: World; coder: number; gamma: number; delta: number; call: Call }> => {
    const w = await setUp();
    const [gamma, delta] = await Promise.all([
      h.newHubProject(w.user, `gamma ${gate}`),
      h.newHubProject(w.user, `delta ${gate}`),
    ]);
    const coder = await h.newAgent(w.user, {
      name: 'Coder',
      tools: ['Read'],
      projectIds: [gamma.id, delta.id],
    });
    await line(w.user, w.managerSeat, await seat(w.user, coder));
    const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${gate}`);
    return { w, coder, gamma: gamma.id, delta: delta.id, call: toolsOf(manager) };
  };

  // What a replacement dispatch must carry beside its text (sessions/replacementHandoff.ts).
  const handoff = {
    state: 'branch feat/old at abc1234, pushed; no uncommitted work; tests green, lint unverified',
    remaining: 'wire the settings page to the new endpoint',
    traps: 'the fixture clock is frozen; never raise a test timeout',
  };

  // A coder of the manager's started in a worktree on feat/old, finished and idle.
  const idleCoderWithWorktree = async (
    { coder, gamma, call }: { coder: number; gamma: number; call: Call },
    name: string,
  ): Promise<string> => {
    const { isBusy } = await import('../modules/sessions/turns');
    const old = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: `GATE ${name}`,
        worktree: { branch: 'feat/old' },
      }),
    );
    await until(() => runs.find((run) => run.sessionId === old));
    release(name);
    await until(() => (isBusy(old) ? undefined : true));
    return old;
  };

  const liveRows = async (
    projectId: number,
  ): Promise<Array<{ id: number; sessionId: string | null; path: string; branch: string }>> => {
    const { default: Worktree } = await import('../database/models/Worktree');
    return (
      await Worktree.findAll({ where: { projectId, status: 'active' }, order: [['id', 'ASC']] })
    ).map(({ id, sessionId, path, branch }) => ({ id, sessionId, path, branch }));
  };

  // High tier (data a session would lose: its build cache). Bug caught: the handoff checking the
  // branch out again into a new folder (or refused as "already checked out"), so target/ and every
  // other ignored file is gone for the new session; the old session still holding the worktree.
  test('the new session runs in the same folder and branch with an ignored file kept, and the old one loses it', async () => {
    const world = await handoffWorld('ho-ok');
    const { coder, gamma, call } = world;
    const old = await idleCoderWithWorktree(world, 'ho-old');
    const [before] = await liveRows(gamma);
    if (before === undefined) throw new Error('the old session has no worktree row');
    expect(before.sessionId).toBe(old);
    // an ignored build cache and the ignore file, neither committed
    const { mkdir } = await import('node:fs/promises');
    await mkdir(`${before.path}/target`);
    await Bun.write(`${before.path}/.gitignore`, 'target/\n');
    await Bun.write(`${before.path}/target/x`, 'cached build');

    const fresh = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE ho-new carry on',
        replacesSessionId: old,
        handoff,
      }),
    );
    const run = await until(() => runs.find((candidate) => candidate.sessionId === fresh));
    const { liveWorktreeOf } = await import('../modules/worktrees/store');
    const { placeOf } = await import('../modules/worktrees/store');
    const { default: Session } = await import('../database/models/Session');
    const oldSession = await Session.findOne({ where: { id: old } });
    expect(await liveRows(gamma)).toEqual([{ ...before, sessionId: fresh }]);
    expect((await liveWorktreeOf(world.w.user, old))?.id).toBeUndefined();
    expect(await placeOf(world.w.user, { id: old, projectId: gamma })).toBeNull();
    expect(oldSession?.projectId).toBe(gamma);
    expect([run.options.cwd, run.options.readOnlyProject]).toEqual([before.path, undefined]);
    expect(run.prompt).toContain(`You took over the worktree of session ${old}`);
    // the brief as given, then the takeover note, then the three labelled sections
    expect(run.prompt.startsWith('GATE ho-new carry on\n\n')).toBe(true);
    const sections = [
      'Handoff from the agent that dispatched you',
      `State (branch, head SHA, pushed or not, uncommitted work, verified and unverified, jobs run with their results and where their output is, every id in full, what waits on someone else):\n${handoff.state}`,
      `Remaining (the work left to do, including any job that has not run to its end, what the task is for and what proves it done, the deciding words quoted):\n${handoff.remaining}`,
      `Traps (pitfalls already hit or known):\n${handoff.traps}`,
    ];
    for (const section of sections) expect(run.prompt).toContain(section);
    expect(run.prompt.indexOf(`You took over the worktree`)).toBeLessThan(
      run.prompt.indexOf(sections[0] ?? ''),
    );
    expect(await Bun.file(`${before.path}/target/x`).text()).toBe('cached build');
    // Bug caught: the old session, sent work after the takeover, running in the folder it handed
    // over (a cwd kept from its first run) with it writable, beside the session that now holds it.
    const oldRunsBefore = runs.filter((candidate) => candidate.sessionId === old).length;
    dispatched(await call('dispatch_agent', { sessionId: old, text: 'old again' }));
    const again = await until(
      () => runs.filter((candidate) => candidate.sessionId === old)[oldRunsBefore],
    );
    expect(again.options.cwd).not.toBe(before.path);
    expect(again.options.readOnlyProject).toBe(true);
    for (const gate of ['ho-new', 'ho-ok']) release(gate);
  });

  // High tier (data a session would lose: what its predecessor was told). Bugs caught: a replacement
  // whose first message lacks the replaced session's conversation (only the brief and the three
  // handoff fields reach it); a replacement later handed off with hand_off whose first message is
  // carried again as a Dispatcher message (or dropped with the replaced session's conversation in
  // it), so the successor sees the handoff text twice or never sees the older conversation.
  test('a replacement starts with the old session’s conversation, and a later hand-off carries each message once', async () => {
    const world = await handoffWorld('ho-conv');
    const { coder, gamma, call, w } = world;
    const old = await idleCoderWithWorktree(world, 'ho-conv-old');
    const oldRun = runs.find((run) => run.sessionId === old);
    if (oldRun === undefined) throw new Error('the old session never ran');
    const at = (second: number): string => `2026-10-31T06:00:0${second}.000Z`;
    const textMessage = (
      role: 'user' | 'assistant',
      second: number,
      text: string,
      uuid: string = crypto.randomUUID(),
    ): Record<string, unknown> => ({
      type: role,
      uuid,
      timestamp: at(second),
      message: {
        role,
        content: role === 'user' ? text : [{ type: 'text', text }],
      },
    });
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: old }, [
      textMessage('user', 1, 'GATE ho-conv-old', oldRun.openingId),
      textMessage('user', 2, 'what does that mean'),
      textMessage('assistant', 3, 'It means the page ships.'),
    ] as never);

    const fresh = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE ho-conv-new carry on',
        replacesSessionId: old,
        handoff,
      }),
    );
    const freshRun = await until(() => runs.find((run) => run.sessionId === fresh));
    const {
      handoffText,
      originalBriefText,
      DISPATCHER_HANDOFF_HEADER,
      PREDECESSOR_HANDOFF_HEADER,
    } = await import('../modules/sessions/replacementHandoff');
    const { CONVERSATION_HEADER } = await import('../modules/sessions/handOffConversation');
    // the brief as given, the takeover note, the old session's conversation word for word (its own
    // first message, the brief it was dispatched with, included), then the dispatcher's handoff
    const oldConversation = `Session ${old}:\n\nDispatcher:\nGATE ho-conv-old\n\nOwner:\nwhat does that mean\n\nAgent:\nIt means the page ships.`;
    const noteEnd = freshRun.prompt.indexOf(CONVERSATION_HEADER);
    expect(noteEnd).toBeGreaterThan(0);
    expect(freshRun.prompt.startsWith('GATE ho-conv-new carry on\n\n')).toBe(true);
    expect(freshRun.prompt.slice(0, noteEnd)).toContain(
      `You took over the worktree of session ${old}`,
    );
    expect(freshRun.prompt.slice(noteEnd)).toBe(
      [
        `${CONVERSATION_HEADER}\n${oldConversation}`,
        handoffText(handoff, DISPATCHER_HANDOFF_HEADER),
      ].join('\n\n'),
    );

    // the replacement's own conversation: its first message as the CLI stored it, then two more
    await sessionStore.append({ projectKey: 'unused', sessionId: fresh }, [
      textMessage('user', 1, freshRun.prompt, freshRun.openingId),
      textMessage('user', 2, 'and the next page?'),
      textMessage('assistant', 3, 'It ships tomorrow.'),
    ] as never);
    const { handOffSession } = await import('../modules/sessions/handOff');
    const view = await handOffSession(w.user, fresh, { ...handoff, traps: 'second hop' });
    const successorRun = await until(() => runs.find((run) => run.sessionId === view.id));
    const successorStart = successorRun.prompt.indexOf(
      originalBriefText('GATE ho-conv-new carry on'),
    );
    expect(successorStart).toBeGreaterThan(0);
    // the replaced session's conversation and the replacement's own, each message once; the
    // replacement's first message (note, conversation, dispatcher handoff) is not one of them
    expect(successorRun.prompt.slice(successorStart)).toBe(
      [
        originalBriefText('GATE ho-conv-new carry on'),
        `${CONVERSATION_HEADER}\n${oldConversation}\n\nSession ${fresh}:\n\nOwner:\nand the next page?\n\nAgent:\nIt ships tomorrow.`,
        handoffText({ ...handoff, traps: 'second hop' }, PREDECESSOR_HANDOFF_HEADER),
      ].join('\n\n'),
    );
    expect(successorRun.prompt).not.toContain(DISPATCHER_HANDOFF_HEADER);
    for (const gate of ['ho-conv-old', 'ho-conv-new', 'ho-conv']) release(gate);
  });

  // Medium tier. Bug caught (Chief, 2026-12-15): a successor handed the whole chain's conversation
  // started at 312k tokens, over the context nudge. Over the budget, a replacement dispatch and a
  // later hand-off each carry the newest messages that fit, whole, the brief and the handoff in
  // full, and one line counting what was left out.
  test('a conversation over the carry budget is cut to its newest messages, with the left-out count, for a replacement and a hand-off', async () => {
    const world = await handoffWorld('ho-cap');
    const { coder, gamma, call, w } = world;
    const old = await idleCoderWithWorktree(world, 'ho-cap-old');
    const oldRun = runs.find((run) => run.sessionId === old);
    if (oldRun === undefined) throw new Error('the old session never ran');
    const at = (second: number): string =>
      `2026-10-31T06:00:${String(second).padStart(2, '0')}.000Z`;
    const textMessage = (
      role: 'user' | 'assistant',
      second: number,
      text: string,
      uuid: string = crypto.randomUUID(),
    ): Record<string, unknown> => ({
      type: role,
      uuid,
      timestamp: at(second),
      message: { role, content: role === 'user' ? text : [{ type: 'text', text }] },
    });
    // the test meter counts a character as a token: two 30,000-token messages are over the budget
    const big = (mark: string): string => `${mark} ${'x'.repeat(30_000)}`;
    const tokenMeter = await import('../modules/claude/tokenMeter');
    const meterCalls = spyOn(tokenMeter, 'measureTokens');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: old }, [
      textMessage('user', 1, 'GATE ho-cap-old', oldRun.openingId),
      textMessage('user', 2, big('MARK-A')),
      textMessage('assistant', 3, big('MARK-B')),
      textMessage('user', 4, 'MARK-C small'),
      textMessage('assistant', 5, 'MARK-D small'),
    ] as never);

    const fresh = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE ho-cap-new carry on',
        replacesSessionId: old,
        handoff,
      }),
    );
    const freshRun = await until(() => runs.find((run) => run.sessionId === fresh));
    const {
      handoffText,
      originalBriefText,
      DISPATCHER_HANDOFF_HEADER,
      PREDECESSOR_HANDOFF_HEADER,
    } = await import('../modules/sessions/replacementHandoff');
    const { CONVERSATION_HEADER, leftOutText } =
      await import('../modules/sessions/handOffConversation');
    expect(leftOutText(1)).toBe(
      '1 earlier message was left out: only the newest 45,000 tokens of the conversation are carried.',
    );
    const carried = freshRun.prompt.slice(freshRun.prompt.indexOf(CONVERSATION_HEADER));
    const carriedConversation = carried.slice(0, carried.indexOf(DISPATCHER_HANDOFF_HEADER));
    expect(carriedConversation.trim().length).toBeLessThanOrEqual(45_000);
    expect(carriedConversation.trim().length + big('MARK-A').length).toBeGreaterThan(45_000);
    const roundsMeasuringConversation = meterCalls.mock.calls.filter(([texts]) =>
      texts.some((text) => text.startsWith('The conversation of the sessions of your chain')),
    );
    meterCalls.mockRestore();
    expect(roundsMeasuringConversation.length).toBeLessThanOrEqual(3);
    expect(carried).toBe(
      [
        `${CONVERSATION_HEADER}\n${leftOutText(2)}\nSession ${old}:\n\nAgent:\n${big('MARK-B')}\n\nOwner:\nMARK-C small\n\nAgent:\nMARK-D small`,
        handoffText(handoff, DISPATCHER_HANDOFF_HEADER),
      ].join('\n\n'),
    );
    expect(freshRun.prompt).not.toContain('MARK-A');

    // the replacement's own big message pushes MARK-B out too; the brief and handoff stay whole
    await sessionStore.append({ projectKey: 'unused', sessionId: fresh }, [
      textMessage('user', 1, freshRun.prompt, freshRun.openingId),
      textMessage('user', 2, big('MARK-E')),
      textMessage('assistant', 3, 'MARK-F small'),
    ] as never);
    const { handOffSession } = await import('../modules/sessions/handOff');
    const view = await handOffSession(w.user, fresh, { ...handoff, traps: 'second hop' });
    const successorRun = await until(() => runs.find((run) => run.sessionId === view.id));
    const successorStart = successorRun.prompt.indexOf(
      originalBriefText('GATE ho-cap-new carry on'),
    );
    expect(successorStart).toBeGreaterThan(0);
    expect(successorRun.prompt.slice(successorStart)).toBe(
      [
        originalBriefText('GATE ho-cap-new carry on'),
        `${CONVERSATION_HEADER}\n${leftOutText(3)}\nSession ${old}:\n\nOwner:\nMARK-C small\n\nAgent:\nMARK-D small\n\nSession ${fresh}:\n\nOwner:\n${big('MARK-E')}\n\nAgent:\nMARK-F small`,
        handoffText({ ...handoff, traps: 'second hop' }, PREDECESSOR_HANDOFF_HEADER),
      ].join('\n\n'),
    );
    for (const gate of ['ho-cap-old', 'ho-cap-new', 'ho-cap']) release(gate);
  });

  // Medium tier. Bug caught: a failed count falling back to a guess, or leaving a half-made
  // successor; the hand-off must refuse, naming the failure, and change nothing.
  test('a failed token count refuses the hand-off, naming the failure, and changes nothing', async () => {
    const world = await handoffWorld('ho-capfail');
    const old = await idleCoderWithWorktree(world, 'ho-capfail-old');
    const { default: Session } = await import('../database/models/Session');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: old }, [
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: '2026-10-31T06:00:01.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'a reply to carry' }] },
      },
    ] as never);
    countFailure.message = 'the token-count call failed';
    try {
      const { handOffSession } = await import('../modules/sessions/handOff');
      await expect(handOffSession(world.w.user, old, handoff)).rejects.toThrow(
        /could not be read or counted: the token-count call failed/,
      );
    } finally {
      countFailure.message = null;
    }
    const row = await Session.findByPk(old);
    expect([row?.retired, row?.replacedBySessionId]).toEqual([false, null]);
    release('ho-capfail-old');
    release('ho-capfail');
  });

  // High tier (a race that gives one folder to two writers). Bug caught: a message to the old
  // session landing between the takeover's idle check and its write, so a run starts in the folder
  // the new session now holds. Either order is right: the takeover refused with a run going, or the
  // old session's run in the shared folder; never an old run in the handed-over folder.
  test('a message to the old session racing the takeover never runs it in the handed-over folder', async () => {
    const world = await handoffWorld('ho-race');
    const { coder, gamma, call } = world;
    const old = await idleCoderWithWorktree(world, 'ho-race-old');
    const [row] = await liveRows(gamma);
    if (row === undefined) throw new Error('the old session has no worktree row');
    const oldRunsBefore = runs.filter((candidate) => candidate.sessionId === old).length;
    const [sent, takeover] = await Promise.all([
      call('dispatch_agent', { sessionId: old, text: 'GATE ho-race-again' }),
      call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE ho-race-new',
        replacesSessionId: old,
        handoff,
      }),
    ]);
    expect(sent.isError).not.toBe(true);
    const [after] = await liveRows(gamma);
    if (takeover.isError === true) {
      expect(after?.sessionId).toBe(old);
    } else {
      expect(after?.sessionId).not.toBe(old);
      await until(() => runs.filter((candidate) => candidate.sessionId === old)[oldRunsBefore]);
      for (const oldRun of runs
        .filter((candidate) => candidate.sessionId === old)
        .slice(oldRunsBefore)) {
        expect(oldRun.options.cwd).not.toBe(row.path);
      }
    }
    for (const gate of ['ho-race-again', 'ho-race-new', 'ho-race']) release(gate);
  });

  // High tier (one folder, two writers). Bug caught: placeOf for the old session started while the
  // handoff holds the worktree, its read still showing the old sessionId (the write not yet
  // committed), and its folder checks finishing after the hold is released, so it hands the old
  // session the folder back. The row is left on the old session here to stand for that stale read.
  test('a place lookup for the old session begun during the handoff never returns the folder', async () => {
    const world = await handoffWorld('ho-stale');
    const old = await idleCoderWithWorktree(world, 'ho-stale-old');
    const [row] = await liveRows(world.gamma);
    if (row === undefined) throw new Error('the old session has no worktree row');
    const { holdForHandoff, placeOf } = await import('../modules/worktrees/store');
    const releaseHold = holdForHandoff(row.id, old);
    const lookup = placeOf(world.w.user, { id: old, projectId: world.gamma });
    releaseHold();
    expect(await lookup).toBeNull();
    release('ho-stale');
  });

  // High tier. Bug caught: a refusal that leaves a new session or moves the worktree, or a
  // handoff of a session that is not the caller's, in another project, still running, with no
  // worktree, or asked for together with worktree or sessionId.
  test.each<[string, string]>([
    ['a session that is not yours', 'No such session'],
    ['a session in another project', 'is not in the project the new agent works in'],
    ['a session with a run going', 'has a run going'],
    ['a session with no worktree', 'has no worktree'],
    ['together with worktree', 'not both'],
    ['together with sessionId', 'only for a new agent'],
  ])('%s is refused with the reason and changes nothing', async (name, why) => {
    const gate = `ho-no-${name.replaceAll(' ', '-')}`;
    const world = await handoffWorld(gate);
    const { w, coder, gamma, delta, call } = world;
    const request: Record<string, unknown> = { agentId: coder, projectId: gamma };
    let old: string;
    if (name === 'a session that is not yours') {
      // started by the owner, not by the manager
      old = (await startOwn(w.user, coder, gamma, `GATE ${gate}-owner`)).sessionId;
    } else if (name === 'a session with a run going') {
      old = dispatched(
        await call('dispatch_agent', {
          agentId: coder,
          projectId: gamma,
          text: `GATE ${gate}-busy`,
          worktree: { branch: 'feat/old' },
        }),
      );
      await until(() => runs.find((run) => run.sessionId === old));
    } else if (name === 'a session with no worktree') {
      old = dispatched(
        await call('dispatch_agent', { agentId: coder, projectId: gamma, text: `${gate} plain` }),
      );
      const { isBusy } = await import('../modules/sessions/turns');
      await until(() => runs.find((run) => run.sessionId === old));
      await until(() => (isBusy(old) ? undefined : true));
    } else {
      old = await idleCoderWithWorktree(world, `${gate}-old`);
    }
    if (name === 'a session in another project') request['projectId'] = delta;
    if (name === 'together with worktree') request['worktree'] = { branch: 'feat/other' };
    if (name === 'together with sessionId') {
      delete request['agentId'];
      delete request['projectId'];
      request['sessionId'] = old;
    }
    const { default: Session } = await import('../database/models/Session');
    const before = await Session.count({ where: { userId: w.user, agentId: coder } });
    const rows = await liveRows(gamma);
    const refused = await call('dispatch_agent', {
      ...request,
      text: `GATE ${gate}-new`,
      replacesSessionId: old,
      handoff,
    });
    expect([refused.isError, textOf(refused)]).toEqual([true, expect.stringContaining(why)]);
    expect(await Session.count({ where: { userId: w.user, agentId: coder } })).toBe(before);
    expect(await liveRows(gamma)).toEqual(rows);
    for (const open of [gate, `${gate}-owner`, `${gate}-busy`, `${gate}-new`]) release(open);
  });

  // High tier (input crossing the tool boundary). Bug caught: a replacement started with no handoff
  // or one with an empty or over-long field, so the new agent lacks what the old one knew; or the
  // refusal not naming the field to fix. The cap is plan_answer's Text cap (4000). Refused before
  // anything is looked up, so the session named in replacesSessionId need not exist.
  const tooLong = 'x'.repeat(4001);
  const full = { state: 'branch b at abc, pushed', remaining: 'finish it', traps: 'none yet' };
  test.each<[string, Record<string, unknown> | undefined, string]>([
    ['no handoff', undefined, 'handoff'],
    ['state missing', { remaining: full.remaining, traps: full.traps }, 'handoff.state'],
    ['state empty', { ...full, state: '' }, 'handoff.state'],
    ['remaining missing', { state: full.state, traps: full.traps }, 'handoff.remaining'],
    ['remaining blank', { ...full, remaining: '  \n ' }, 'handoff.remaining'],
    ['traps missing', { state: full.state, remaining: full.remaining }, 'handoff.traps'],
    ['traps empty', { ...full, traps: '' }, 'handoff.traps'],
    ['traps over the cap', { ...full, traps: tooLong }, 'handoff.traps'],
    ['an unknown field', { ...full, extra: 'x' }, 'extra'],
  ])('a replacement with %s is refused naming %s', async (_name, given, field) => {
    const gate = `hf-${_name.replaceAll(' ', '-')}`;
    const { coder, gamma, call } = await handoffWorld(gate);
    const refused = await call('dispatch_agent', {
      agentId: coder,
      projectId: gamma,
      text: `GATE ${gate}-new`,
      replacesSessionId: 'no-such-session',
      ...(given === undefined ? {} : { handoff: given }),
    });
    expect([refused.isError, textOf(refused)]).toEqual([true, expect.stringContaining(field)]);
    expect(runs.some((run) => run.prompt.includes(`GATE ${gate}-new`))).toBe(false);
    release(gate);
  });

  // Medium tier (the dispatch contract). Bug caught: a handoff accepted where nothing is replaced
  // (it would be dropped silently), or a normal dispatch changed: its first message must be its
  // text and nothing more.
  test('a handoff without replacesSessionId is refused, and a normal dispatch is unchanged', async () => {
    const { coder, gamma, call } = await handoffWorld('hf-normal');
    for (const extra of [{}, { worktree: { branch: 'feat/hf-normal' } }]) {
      const refused = await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE hf-normal-refused',
        handoff: full,
        ...extra,
      });
      expect([refused.isError, textOf(refused)]).toEqual([
        true,
        expect.stringContaining('handoff is only for a replacement'),
      ]);
    }
    const plain = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE hf-normal-new',
      }),
    );
    const run = await until(() => runs.find((candidate) => candidate.sessionId === plain));
    expect(run.prompt).toBe(`GATE hf-normal-new${TEST_BRIEF_TEXT}`);
    expect(runs.some((candidate) => candidate.prompt.includes('GATE hf-normal-refused'))).toBe(
      false,
    );
    for (const gate of ['hf-normal', 'hf-normal-new']) release(gate);
  });

  const reportsOf = (lead: Run, sessionId: string): number =>
    lead.sent.filter((text) => text.includes(`Session ${sessionId}`)).length;

  // The owner types to the session after it reported (its next runs are built over the owner's own
  // connection, which binds no dispatcher), then the hub wakes it on its own (a message with no
  // sender); answers how many reports its lead was sent for the hub's run.
  const reportsOfHubRunAfterOwnerChat = async (
    user: number,
    lead: Run,
    sessionId: string,
  ): Promise<number> => {
    const { isBusy } = await import('../modules/sessions/turns');
    const { sendHubMessage } = await import('../modules/sessions/dispatch');
    await until(() => (reportsOf(lead, sessionId) === 1 ? true : undefined));
    const socket = await ownerSocket(user);
    const before = runs.filter((run) => run.sessionId === sessionId).length;
    socket.send({ type: 'send', sessionId, text: 'a word from the owner' });
    await until(() =>
      runs.filter((run) => run.sessionId === sessionId).length > before ? true : undefined,
    );
    await until(() => (isBusy(sessionId) ? undefined : true));
    await sendHubMessage(user, sessionId, 'a child of yours reported', null);
    await until(() => (reportsOf(lead, sessionId) > 1 ? true : undefined));
    await h.api(user, 'GET', '/api/v1/health');
    return reportsOf(lead, sessionId) - 1;
  };

  // High tier (state machine: who is owed a report). Bug caught (Card #1688, cases 1, 2 and 4): a
  // dispatched worker the owner had typed to, then started by the hub (a carry-on after a pause, a
  // gate's ask, a wake-up), finished with no dispatcher bound, so its report went nowhere and the
  // lead's wait said it had already reached it.
  test('a dispatched worker run the hub started after the owner chatted reports to its lead', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE rl-m');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE rl-w',
      }),
    );
    await until(() => runs.find((run) => run.sessionId === child));
    release('rl-w');
    expect(await reportsOfHubRunAfterOwnerChat(w.user, manager, child)).toBe(1);
    release('rl-m');
  });

  // High tier (state machine: who is owed a report). Bug caught (Card #1688, case 2): the same loss
  // for a session dispatched with replacesSessionId, whose lead is the session that dispatched it.
  test('a replacement run the hub started after the owner chatted reports to its lead', async () => {
    const world = await handoffWorld('rl-rep');
    const { coder, gamma, call } = world;
    const old = await idleCoderWithWorktree(world, 'rl-rep-old');
    const fresh = dispatched(
      await call('dispatch_agent', {
        agentId: coder,
        projectId: gamma,
        text: 'GATE rl-rep-new',
        replacesSessionId: old,
        handoff,
      }),
    );
    await until(() => runs.find((run) => run.sessionId === fresh));
    release('rl-rep-new');
    const lead = runs.find((run) => run.prompt === 'GATE rl-rep');
    if (lead === undefined) throw new Error('the lead never ran');
    expect(await reportsOfHubRunAfterOwnerChat(world.w.user, lead, fresh)).toBe(1);
    release('rl-rep');
  });

  // High tier (state machine: who is owed a report). Bug caught (Card #1688, cases 1 and 5): a
  // hand-off successor of a session whose own report was given already was bound to no dispatcher
  // (only a binding the old session still held is copied), so its closing report went nowhere.
  test('the successor of a session that had reported still reports to the lead that dispatched it', async () => {
    const world = await handoffWorld('rl-ho');
    const old = await idleCoderWithWorktree(world, 'rl-ho-old');
    const lead = runs.find((run) => run.prompt === 'GATE rl-ho');
    if (lead === undefined) throw new Error('the lead never ran');
    await until(() => (reportsOf(lead, old) === 1 ? true : undefined));
    const { handOffSession } = await import('../modules/sessions/handOff');
    const successor = await handOffSession(world.w.user, old, handoff);
    await until(() => (reportsOf(lead, successor.id) > 0 ? true : undefined));
    await h.api(world.w.user, 'GET', '/api/v1/health');
    expect(reportsOf(lead, successor.id)).toBe(1);
    release('rl-ho');
  });

  // Medium tier. Bug caught (Card #1688 design): the owner chatting directly with a worker its lead
  // dispatched, the fallback to the parent waking the lead for a run that is the owner's own.
  test('the owner chatting with a dispatched worker wakes no lead', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE rc-m');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE rc-w',
      }),
    );
    await until(() => runs.find((run) => run.sessionId === child));
    release('rc-w');
    await until(() => (reportsOf(manager, child) === 1 ? true : undefined));
    const socket = await ownerSocket(w.user);
    const before = runs.filter((run) => run.sessionId === child).length;
    socket.send({ type: 'send', sessionId: child, text: 'a word from the owner' });
    await until(() =>
      runs.filter((run) => run.sessionId === child).length > before ? true : undefined,
    );
    const { isBusy } = await import('../modules/sessions/turns');
    await until(() => (isBusy(child) ? undefined : true));
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(reportsOf(manager, child)).toBe(1);
    release('rc-m');
  });
});

describe('getting the results back', () => {
  // Medium tier (the dispatch flow). Bug caught: dispatch blocking until the child finishes, two
  // children in two projects not running side by side or not both reported, a report missing the
  // closing reply or the hub's figures, or a result a wait took also sent as a hub message, or
  // given to a second wait; or the dispatcher's session view not saying it is waiting while its
  // wait blocks, or still saying so after the wait has answered.
  test('dispatch answers at once, and one wait takes both projects’ results, once', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE flow-m manage');
    const call = toolsOf(manager);
    const one = dispatched(
      await call('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE flow-1',
      }),
    );
    const two = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE flow-2' }),
    );
    const [runOne, runTwo] = [one, two].map((id) => runs.find((run) => run.sessionId === id));
    // both started, neither finished, each in its own project
    expect([runOne?.finished, runTwo?.finished]).toEqual([false, false]);
    expect(runOne?.options.cwd).not.toBe(runTwo?.options.cwd);

    // released only once the wait is registered on both, or the results would go out as hub
    // messages before the wait asked for them
    const waiting = call('wait_for_agents', { sessionIds: [one, two] });
    await untilWaiting(w.user, manager.sessionId);
    const stateOf = async (sessionId: string): Promise<string> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`)).json.state as string;
    expect(await stateOf(manager.sessionId)).toBe('waiting');
    const children = await h.api(w.user, 'GET', `/api/v1/sessions/${manager.sessionId}/children`);
    // created a few ms apart, so compared as a set rather than in creation order
    expect(
      children.json
        .map((view: { id: string; state: string }) => `${view.id} ${view.state}`)
        .toSorted(),
    ).toEqual([`${one} running`, `${two} running`].toSorted());
    release('flow-2');
    release('flow-1');
    const answer = textOf(await waiting);
    expect(await stateOf(manager.sessionId)).toBe('running');
    expect(answer).toContain(`Session ${one}: finished.`);
    expect(answer).toContain(`Session ${two}: finished.`);
    expect(answer).toContain('Its closing reply:\ndone: GATE flow-1');
    expect(answer).toContain('Its closing reply:\ndone: GATE flow-2');
    expect(answer).toContain('used 15 tokens (input 10, output 5');

    expect(textOf(await call('wait_for_agents', { sessionIds: [one] }))).toBe(
      `Session ${one}: idle; its last result already reached you.`,
    );
    expect(manager.sent).toEqual([]);
    release('flow-m');
    await until(() => (manager.finished ? true : undefined));
    expect(runs.filter((run) => run.sessionId === manager.sessionId)).toHaveLength(1);
  });

  // Medium tier (the wait flow). Bug caught: a wait with no ids refused, or taking only some of
  // the dispatched sessions, or listing a session that is not running, or blocking when none runs
  // instead of answering at once with what it found (card #442).
  test('a wait with no ids takes every running child, and answers at once when none runs', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE all-m manage');
    const call = toolsOf(manager);
    expect(textOf(await call('wait_for_agents', {}))).toContain('nothing to wait for');
    const one = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.alpha, text: 'GATE all-1' }),
    );
    const two = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE all-2' }),
    );
    const waiting = call('wait_for_agents', {});
    await untilWaiting(w.user, manager.sessionId);
    release('all-2');
    release('all-1');
    const answer = textOf(await waiting);
    expect(answer).toContain(`Session ${one}: finished.`);
    expect(answer).toContain(`Session ${two}: finished.`);
    // both finished, so nothing runs now and the next wait with no ids is the answer at once
    expect(textOf(await call('wait_for_agents', {}))).toContain('nothing to wait for');
    release('all-m');
    await until(() => (manager.finished ? true : undefined));
  });

  // Medium tier. Bug caught: a wait that ran out of time stopping the child, answering with the
  // CLI's timeout instead of "still running", or the child's later result lost, or sent twice,
  // instead of reaching the busy dispatcher once as a hub message.
  test('a wait that runs out leaves the child working, and its result reaches the busy dispatcher once', async () => {
    await updateHubSettings({ waitTimeoutSeconds: 5 });
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE late-m manage');
    const call = toolsOf(manager);
    const child = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE late-c' }),
    );
    // The wait runs out after the 2 seconds the setting leaves it (5 s less the 3 s margin). Its
    // timer, and only a timer of that length, fires at once instead of sleeping.
    const realSetTimeout = globalThis.setTimeout;
    const quickWait = spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      ms?: number,
    ) => realSetTimeout(handler, ms === 2_000 ? 0 : ms)) as unknown as typeof setTimeout);
    let answer: string;
    try {
      answer = textOf(await call('wait_for_agents', { sessionIds: [child] }));
    } finally {
      quickWait.mockRestore();
    }
    expect(answer).toStartWith(`Session ${child}: still running`);
    const childRun = runs.find((run) => run.sessionId === child);
    expect([childRun?.cancelled, childRun?.finished]).toEqual([false, false]);

    release('late-c');
    const [wakeUp] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
    expect(wakeUp).toStartWith('<hub-message>\n');
    expect(wakeUp).toContain(`Session ${child}: finished.`);
    expect(wakeUp).toContain('done: GATE late-c');
    release('late-m');
    await until(() => (manager.finished ? true : undefined));
    expect(manager.sent).toHaveLength(1);
  });

  // Medium tier. Bug caught: an idle dispatcher never told (no run started for the result), told
  // twice, or a stopped child's result sent as a hub message on top of the stop's own answer, or a
  // stop that leaves the child running; over the socket, a dispatch or a report not sent as exactly
  // one flow from sender to receiver, a finished report not a debrief or a stopped one not a failure.
  test('an idle dispatcher is woken by a run of its own, and a stop takes its own result', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE idle-m manage');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE idle-c',
      }),
    );
    release('idle-m');
    await until(() => (manager.finished ? true : undefined));
    release('idle-c');
    const woken = await until(() =>
      runs.find((run) => run.sessionId === manager.sessionId && run !== manager),
    );
    expect(woken.prompt).toStartWith('<hub-message>\n');
    expect(woken.prompt).toContain(`Session ${child}: finished.`);
    await until(() => (woken.finished ? true : undefined));

    const call = toolsOf(woken);
    const doomed = dispatched(
      await call('dispatch_agent', { sessionId: child, text: 'GATE idle-d again' }),
    );
    expect(doomed).toBe(child);
    const stopped = textOf(await call('kill_agent', { sessionId: child }));
    expect(stopped).toContain(`Session ${child}: stopped before it finished.`);
    expect(runs.find((run) => run.prompt === 'GATE idle-d again')?.cancelled).toBe(true);
    expect(textOf(await call('kill_agent', { sessionId: child }))).toBe(
      `Session ${child}: not running, nothing to kill.`,
    );
    // one wake-up run in all: the stopped child's result went to stop_agent only
    expect(runs.filter((run) => run.sessionId === manager.sessionId)).toHaveLength(2);
    const lead = manager.sessionId;
    expect((await flowsOn(w.user, socket, 4)).toSorted()).toEqual(
      [
        [lead, child, 'delegate', 'message'],
        [child, lead, 'delegate', 'debrief'],
        [lead, child, 'delegate', 'message'],
        [child, lead, 'delegate', 'failure'],
      ].toSorted(),
    );
    await socket.close();
  });

  // Medium tier. Bug caught: a worker's report going to the manager above its lead, because the
  // outermost dispatcher's registration won, so the lead never heard from its own worker and the
  // manager heard from the worker instead of the lead.
  test('a worker’s report reaches the lead that dispatched it, and the manager hears only from the lead', async () => {
    const w = await setUp();
    const leadAgent = await extraAgent(w, 'Lead', ['Read', ...HUB_TOOLS]);
    const leadSeat = await seat(w.user, leadAgent);
    // the lead gets a worker of its own, apart from the setUp worker under the manager; the lower
    // line first, since a seat with a leader cannot take on a seat with none (the level rule)
    const gruntAgent = await extraAgent(w, 'Grunt', ['Read']);
    await line(w.user, leadSeat, await seat(w.user, gruntAgent));
    await line(w.user, w.managerSeat, leadSeat);
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE tri-m manage');
    const leadId = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: leadAgent,
        projectId: w.alpha,
        text: 'GATE tri-l lead',
      }),
    );
    const lead = await until(() => runs.find((run) => run.sessionId === leadId));
    const workerId = dispatched(
      await toolsOf(lead)('dispatch_agent', {
        agentId: gruntAgent,
        projectId: w.alpha,
        text: 'GATE tri-w work',
      }),
    );
    release('tri-w');
    await until(() => (lead.sent.length + manager.sent.length > 0 ? true : undefined));
    expect(manager.sent).toEqual([]);
    expect(lead.sent).toHaveLength(1);
    expect(lead.sent[0]).toContain(`Session ${workerId}: finished.`);

    release('tri-l');
    const [heard] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
    expect(heard).toContain(`Session ${leadId}: finished.`);
    expect(manager.sent).toHaveLength(1);
    release('tri-m');
  });

  // A manager that dispatched a lead, which dispatched a worker; the three runs are open on the gates
  // `<tag>-m`, `<tag>-l` and `<tag>-w`.
  const threeLevels = async (tag: string) => {
    const w = await setUp();
    const leadAgent = await extraAgent(w, 'Lead', ['Read', ...HUB_TOOLS]);
    const leadSeat = await seat(w.user, leadAgent);
    const gruntAgent = await extraAgent(w, 'Grunt', ['Read']);
    await line(w.user, leadSeat, await seat(w.user, gruntAgent));
    await line(w.user, w.managerSeat, leadSeat);
    const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${tag}-m manage`);
    const leadId = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: leadAgent,
        projectId: w.alpha,
        text: `GATE ${tag}-l lead`,
      }),
    );
    const lead = await until(() => runs.find((run) => run.sessionId === leadId));
    const workerId = dispatched(
      await toolsOf(lead)('dispatch_agent', {
        agentId: gruntAgent,
        projectId: w.alpha,
        text: `GATE ${tag}-w work`,
      }),
    );
    const worker = await until(() => runs.find((run) => run.sessionId === workerId));
    return { w, manager, lead, leadId, worker, workerId };
  };

  // Medium tier. Bug caught: a stop aimed at a lead that has finished its own run while its worker
  // still works: it answered "not running" and left the worker, whose result then woke the stopped
  // lead, which started over from nothing.
  test('stopping an idle lead stops the worker still running below it, and wakes no one', async () => {
    const { w, manager, lead, leadId, worker, workerId } = await threeLevels('scA');
    release('scA-l');
    await until(() => (lead.finished ? true : undefined));
    const answer = textOf(await toolsOf(manager)('kill_agent', { sessionId: leadId }));
    expect(answer).toContain(`Session ${leadId}: not running, nothing to kill.`);
    expect(answer).toContain(`Also killed below it: ${workerId}.`);
    expect(worker.cancelled).toBe(true);
    await h.api(w.user, 'GET', '/api/v1/health');
    // the lead was not started again by the worker's stopped result
    expect(runs.filter((run) => run.sessionId === leadId)).toHaveLength(1);
    expect(lead.sent).toEqual([]);
    release('scA-m');
  });

  // Medium tier. Bug caught: a stop aimed at a lead that is running leaving its worker running, or
  // the worker's stopped result reaching the lead it was stopped under, or the lead's own result
  // sent to the manager on top of the stop's answer.
  test('stopping a running lead stops the worker below it too, and only the stop hears of either', async () => {
    const { w, manager, lead, leadId, worker, workerId } = await threeLevels('scB');
    const answer = textOf(await toolsOf(manager)('kill_agent', { sessionId: leadId }));
    expect(answer).toContain(`Session ${leadId}: stopped before it finished.`);
    expect(answer).toContain(`Also killed below it: ${workerId}.`);
    expect([lead.cancelled, worker.cancelled]).toEqual([true, true]);
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(runs.filter((run) => run.sessionId === leadId)).toHaveLength(1);
    expect([lead.sent, manager.sent]).toEqual([[], []]);
    release('scB-m');
  });
  // High tier (authorization). Bug caught, one row each: agent_status or wait_for_agents refusing a
  // session two levels down ("No such session", card #444); a wait there taking the report its own
  // dispatcher is owed, so the worker-lead is never told its worker finished; the wait or the
  // status reaching a session outside the caller's own dispatch tree (a session the owner started,
  // or another user's); sight being read as the right to send to, kill or pause it.
  test('a session below the delegates is seen and observed by the lead, which takes nothing and reaches no further', async () => {
    const { w, manager, lead, workerId } = await threeLevels('scC');
    const outsider = await startOwn(w.user, w.worker, w.alpha, 'GATE scC-o alone');
    const other = await setUp();
    const foreign = await startOwn(other.user, other.worker, other.alpha, 'GATE scC-f theirs');
    const call = toolsOf(manager);

    expect(textOf(await call('agent_status', { sessionIds: [workerId] }))).toContain(
      `Session ${workerId}`,
    );
    expect(textOf(await call('agent_status', { sessionIds: [workerId] }))).toContain('running');

    const waiting = call('wait_for_agents', { sessionIds: [workerId] });
    await untilWaiting(w.user, manager.sessionId);
    release('scC-w');
    const answer = textOf(await waiting);
    expect(answer).toContain(`Session ${workerId}: finished.`);
    expect(answer).toContain('Its closing reply:\ndone: GATE scC-w work');
    // the worker-lead is still sent the report it is owed, once; the wait took nothing from it
    const [heard] = await until(() => (lead.sent.length > 0 ? lead.sent : undefined));
    expect(heard).toContain(`Session ${workerId}: finished.`);
    expect([lead.sent.length, manager.sent]).toEqual([1, []]);
    expect(textOf(await call('wait_for_agents', { sessionIds: [workerId] }))).toBe(
      `Session ${workerId}: idle; its last result went to the agent that dispatched it.`,
    );

    // outside the subtree: sight and wait refused, and sight below gives no send, kill or pause
    for (const target of [outsider.sessionId, foreign.sessionId]) {
      for (const tool of ['agent_status', 'wait_for_agents']) {
        const refused = await call(tool, { sessionIds: [target] });
        expect([
          target,
          tool,
          refused.isError,
          textOf(refused).endsWith(': No such session'),
        ]).toEqual([target, tool, true, true]);
      }
    }
    for (const [tool, input] of [
      ['dispatch_agent', { sessionId: workerId, text: 'hi' }],
      ['kill_agent', { sessionId: workerId }],
      ['pause_agent', { sessionId: workerId }],
    ] as const) {
      expect([tool, textOf(await call(tool, input)).endsWith(': No such session')]).toEqual([
        tool,
        true,
      ]);
    }
    release('scC-l');
    release('scC-m');
    release('scC-o');
    release('scC-f');
  });
});

const CONSULTING = ['Read', 'mcp__hub__consult_agent', ...HUB_TOOLS];

describe('consulting along consult lines', () => {
  // High tier (authorization). Bug caught, one row each: a consult line honoured in one direction
  // only; a definition with no line, or only a delegate line, consulted (a delegate line read as a
  // consult line); another user's agent consulted; a refusal without the list of those the caller
  // may consult; a follow-up sent through consult_agent to a session that is not a consultant the
  // caller asked (one it dispatched to work, or another user's consultant).
  test('reaches the seats a consult line joins it to, in either direction, and nothing else', async () => {
    const w = await setUp();
    const other = await setUp();
    const asker = await extraAgent(w, 'Asker', CONSULTING);
    const askerSeat = await seat(w.user, asker);
    const down = await extraAgent(w, 'Down', ['Read']);
    const up = await extraAgent(w, 'Up', ['Read']);
    const lead = await extraAgent(w, 'Lead', ['Read']);
    const stranger = await extraAgent(w, 'Stranger', ['Read']);
    await line(w.user, askerSeat, await seat(w.user, down), 'consult');
    await line(w.user, await seat(w.user, up), askerSeat, 'consult');
    await line(w.user, askerSeat, await seat(w.user, lead));
    await seat(w.user, stranger);
    const otherAsker = await extraAgent(other, 'Asker', CONSULTING);
    const otherAskerSeat = await seat(other.user, otherAsker);
    await line(other.user, otherAskerSeat, other.workerSeat, 'consult');

    const askerRun = await startOwn(w.user, asker, w.alpha, 'GATE creach-a ask');
    const call = toolsOf(askerRun);
    const allowed = `Down (agentId ${down}), Up (agentId ${up})`;
    for (const [agentId, expected] of [
      [down, 'sessionId: '],
      [up, 'sessionId: '],
      [
        lead,
        `Consult refused: agent ${lead} is not one you may consult. Your seat's consult lines reach: ${allowed}.`,
      ],
      [
        stranger,
        `Consult refused: agent ${stranger} is not one you may consult. Your seat's consult lines reach: ${allowed}.`,
      ],
      [
        other.worker,
        `Consult refused: agent ${other.worker} is not one you may consult. Your seat's consult lines reach: ${allowed}.`,
      ],
    ] as const) {
      const answer = textOf(await call('consult_agent', { agentId, text: 'which file?' }));
      expect([agentId, answer.startsWith('sessionId: ') ? 'sessionId: ' : answer]).toEqual([
        agentId,
        expected,
      ]);
    }

    const worker = dispatched(
      await call('dispatch_agent', { agentId: lead, projectId: w.alpha, text: 'GATE creach-l' }),
    );
    const otherRun = await startOwn(other.user, otherAsker, other.alpha, 'GATE creach-o');
    const foreign = dispatched(
      await toolsOf(otherRun)('consult_agent', { agentId: other.worker, text: 'theirs' }),
    );
    for (const sessionId of [worker, foreign]) {
      expect(textOf(await call('consult_agent', { sessionId, text: 'more' }))).toBe(
        'Consult refused: No such session',
      );
    }
    for (const gate of ['creach-a', 'creach-l', 'creach-o']) release(gate);
  });

  // Medium tier (the consult flow). Bug caught: a consultant started with hub tools, a writable
  // project or no read-only hook, not recorded as the asker's child, not told what it is and who
  // asked, or not listed by agent_status; its answer not reaching the asker the way a dispatched
  // agent's does; a follow-up starting a fresh conversation instead of resuming, or losing the
  // read-only mode; the asker not told in its prompt whom it may consult; or the consultant titled
  // with the hub's note instead of its agent and the question; over the socket, a question or an
  // answer not sent as a flow along a consult line, or the answer sent as a debrief.
  test('a consultant runs read-only as the asker’s child, its answer comes back, and a follow-up resumes it', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const asker = await extraAgent(w, 'Asker', CONSULTING);
    const expert = await extraAgent(w, 'Expert', ['Read', 'Write', 'Bash', ...HUB_TOOLS]);
    const askerSeat = await seat(w.user, asker);
    await line(w.user, askerSeat, await seat(w.user, expert), 'consult');
    // a delegate line too, so the asker is granted agent_status
    await line(w.user, askerSeat, await seat(w.user, await extraAgent(w, 'Helper', ['Read'])));
    const askerRun = await startOwn(w.user, asker, w.alpha, 'GATE cflow-a ask');
    expect(
      askerRun.options.context.find(
        (part) => part.source === 'lineContext' && part.kind === 'consult',
      )?.text,
    ).toContain(`- Expert (agentId ${expert})`);
    const call = toolsOf(askerRun);

    const consultant = dispatched(
      await call('consult_agent', { agentId: expert, text: 'Which file holds the config?' }),
    );
    const first = await until(() => runs.find((run) => run.sessionId === consultant));
    expect(first.prompt).toStartWith(
      '<hub-message>\nYou are a read-only consultant. The agent Asker',
    );
    expect(first.prompt).toEndWith('\n\nWhich file holds the config?');
    expect([
      first.resume,
      first.options.readOnlyProject,
      first.options.hooks?.PreToolUse?.length,
      first.options.hubTools,
      first.options.tools,
      first.options.cwd,
    ]).toEqual([false, true, 1, undefined, ['Bash', 'Read', 'Write'], askerRun.options.cwd]);
    const view = await h.api(w.user, 'GET', `/api/v1/sessions/${consultant}`);
    expect(view.json.parentSessionId).toBe(askerRun.sessionId);
    expect(view.json.title).toBe('Expert: Which file holds the config?');
    // Bug caught: a consultant carrying no brief, so the top-level list cannot tell it was dispatched
    // once its asker's row is gone (sessions.ts findAllSessions)
    const { default: SessionRow } = await import('../database/models/Session');
    expect((await SessionRow.findByPk(consultant))?.originalBrief).toBe(
      'Which file holds the config?',
    );
    expect(textOf(await call('agent_status', {}))).toContain(consultant);

    const [answer] = await until(() => (askerRun.sent.length > 0 ? askerRun.sent : undefined));
    expect(answer).toContain(`Session ${consultant}: finished.`);
    expect(answer).toContain('Which file holds the config?');

    expect(
      textOf(await call('consult_agent', { sessionId: consultant, text: 'And the tests?' })),
    ).toBe(`sessionId: ${consultant}`);
    const second = await until(() => runs.find((run) => run.prompt === 'And the tests?'));
    expect([second.sessionId, second.resume, second.options.readOnlyProject]).toEqual([
      consultant,
      true,
      true,
    ]);
    await until(() => (askerRun.sent.length > 1 ? true : undefined));
    const [ask, reply] = [
      [askerRun.sessionId, consultant, 'consult', 'message'],
      [consultant, askerRun.sessionId, 'consult', 'message'],
    ];
    expect((await flowsOn(w.user, socket, 4)).toSorted()).toEqual(
      [ask, reply, ask, reply].toSorted(),
    );
    await socket.close();
    release('cflow-a');
  });
});

describe('asking the agent that dispatched you', () => {
  // Medium tier (the ask flow; the question rules are their own table, sessions/questions.test.ts).
  // Bug caught: a dispatcher blocked in wait_for_agents not told of the question until its wait
  // runs out; the question also sent as a hub message on top of the wait's answer; an answer not
  // reaching the blocked asker, or the asker not carrying on after it; the asker's session view not
  // saying it is waiting while it is blocked, or asking while its question is open and not after
  // it is answered; a session nobody dispatched left blocked instead of refused.
  test('a waiting dispatcher gets the question early, and its answer unblocks the asker', async () => {
    const w = await setUp();
    const asker = await extraAgent(w, 'Asker', ['Read', 'mcp__hub__ask_agent']);
    const lead = await extraAgent(w, 'Lead', [
      'Read',
      'mcp__hub__answer_agent',
      'mcp__hub__ask_agent',
      ...HUB_TOOLS,
    ]);
    const leadSeat = await seat(w.user, lead);
    await line(w.user, leadSeat, await seat(w.user, asker));
    // a delegator above the lead, so its seat is granted ask_agent too
    await line(w.user, w.managerSeat, leadSeat);
    const leadRun = await startOwn(w.user, lead, w.alpha, 'GATE ask-l lead');
    const call = toolsOf(leadRun);
    expect(textOf(await call('ask_agent', { text: 'anyone?' }))).toStartWith(
      'Ask refused: no agent dispatched you',
    );

    const child = dispatched(
      await call('dispatch_agent', { agentId: asker, projectId: w.alpha, text: 'GATE ask-c' }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));
    const stateOf = async (sessionId: string): Promise<string> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`)).json.state as string;
    const askingOf = async (sessionId: string): Promise<boolean> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`)).json.asking as boolean;
    const reaches = async (sessionId: string, state: string): Promise<void> => {
      while ((await stateOf(sessionId)) !== state) await Bun.sleep(2);
    };
    const leadWaits = async (): Promise<void> => reaches(leadRun.sessionId, 'waiting');
    // its run is on record, so the state read below is the ask's and not a run not yet recorded
    await reaches(child, 'running');
    const waiting = call('wait_for_agents', { sessionIds: [child] });
    await leadWaits();
    const asking = toolsOf(childRun)('ask_agent', { text: 'Which branch?' });

    const early = textOf(await waiting);
    const questionId = /questionId (\S+)\)/.exec(early)?.[1] ?? '';
    expect(early).toStartWith(`Session ${child} (Asker) asks you a question`);
    expect(early).toContain('Which branch?');
    expect(early).toContain(`Session ${child}: still running`);
    expect(await stateOf(child)).toBe('waiting');
    expect(await askingOf(child)).toBe(true);
    expect(textOf(await call('answer_agent', { questionId, text: 'Use dev.' }))).toBe(
      'Answer delivered; the agent carries on with it.',
    );
    expect(textOf(await asking)).toBe('Use dev.');
    expect(await stateOf(child)).toBe('running');
    expect(await askingOf(child)).toBe(false);
    expect(leadRun.sent).toEqual([]);

    // released once the wait blocks, or the result would go out as a hub message instead
    const finishing = call('wait_for_agents', { sessionIds: [child] });
    await leadWaits();
    release('ask-c');
    expect(textOf(await finishing)).toContain(`Session ${child}: finished.`);
    release('ask-l');
  });
});

describe('an ask_agent whose wait throws', () => {
  // Medium tier (the ask flow). Bug caught (Card #1100): a throw from messageFlow,
  // markSessionWaiting or timeOrAbort left the asker's question open, so its session showed
  // asking for good and its dispatcher's wait_for_agents kept returning at once with it.
  const throwsFrom: Array<[string, string, () => Promise<object>]> = [
    ['messageFlow', 'flow', async () => import('../modules/sessions/reports')],
    ['markSessionWaiting', 'mark', async () => import('../modules/sessions/sessions')],
    ['timeOrAbort', 'wait', async () => import('../modules/sessions/timeOrAbort')],
  ];
  test.each(throwsFrom)('a throw from %s still withdraws the question', async (name, tag, load) => {
    const w = await setUp();
    const asker = await extraAgent(w, `Asker ${tag}`, ['Read', 'mcp__hub__ask_agent']);
    const lead = await extraAgent(w, `Lead ${tag}`, ['Read', 'mcp__hub__ask_agent', ...HUB_TOOLS]);
    const leadSeat = await seat(w.user, lead);
    await line(w.user, leadSeat, await seat(w.user, asker));
    await line(w.user, w.managerSeat, leadSeat);
    const leadRun = await startOwn(w.user, lead, w.alpha, `GATE ask-throw-${tag}-l`);
    const child = dispatched(
      await toolsOf(leadRun)('dispatch_agent', {
        agentId: asker,
        projectId: w.alpha,
        text: `GATE ask-throw-${tag}-c`,
      }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));
    const failing = spyOn(await load(), name as never).mockImplementation((() => {
      throw new Error(`${name} broke`);
    }) as never);
    let refused: string;
    try {
      refused = textOf(await toolsOf(childRun)('ask_agent', { text: 'Which branch?' }));
    } finally {
      failing.mockRestore();
    }
    expect(refused).toBe('Ask refused: the hub could not do this. Try again later.');
    const { questionsFor } = await import('../modules/sessions/questions');
    expect(questionsFor(leadRun.sessionId)).toEqual([]);
    const view = await h.api(w.user, 'GET', `/api/v1/sessions/${child}`);
    expect(view.json.asking).toBe(false);
    release(`ask-throw-${tag}-c`);
    release(`ask-throw-${tag}-l`);
  });
});

describe('the back brief', () => {
  // Medium tier (the back brief flow; the brief mode's tool rule is its own row pair,
  // claude/modeHook.test.ts). Bug caught: a delegate on a back brief line started without the read
  // hook or the hub's block, or one on a line with the switch off started briefing; the dispatcher
  // not told the report is a back brief and how to answer it; an addendum starting the work; an
  // approval not stored (the next message still briefing) or approve accepted for a session not
  // in brief mode; agent_status not showing the wait; a back brief's report not sent as a backBrief
  // flow.
  test('a delegate briefs first, an addendum re-briefs, and an approval starts the work', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const briefer = await extraAgent(w, 'Briefer', ['Read', 'Write']);
    const briefLine = await line(w.user, w.managerSeat, await seat(w.user, briefer));
    expect(
      (await h.api(w.user, 'PATCH', `/api/v1/org/lines/${briefLine}`, { backBrief: true })).status,
    ).toBe(200);
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE brief-m manage');
    const call = toolsOf(manager);
    const runsOf = (sessionId: string): Array<Run> =>
      runs.filter((run) => run.sessionId === sessionId);
    const reported = async (count: number): Promise<string> => until(() => manager.sent[count - 1]);

    const child = dispatched(
      await call('dispatch_agent', { agentId: briefer, projectId: w.alpha, text: 'Paint it.' }),
    );
    const [first] = await until(() => (runsOf(child).length === 1 ? runsOf(child) : undefined));
    expect(first?.prompt).toStartWith('<hub-message>\nThis is a back brief.');
    expect(first?.prompt).toContain('\n\nPaint it.');
    expect(first?.options.hooks?.PreToolUse).toHaveLength(1);
    // its project's shared folder is read-only like every session's without a worktree; the hook
    // alone holds the brief
    expect(first?.options.readOnlyProject).toBe(true);
    const brief = await reported(1);
    expect(brief).toContain('An agent you dispatched has sent its back brief.');
    expect(brief).toContain(`approve it, call dispatch_agent with sessionId ${child}`);
    expect(await flowsOn(w.user, socket, 2)).toEqual([
      [manager.sessionId, child, 'delegate', 'message'],
      [child, manager.sessionId, 'delegate', 'backBrief'],
    ]);
    await socket.close();
    expect(textOf(await call('agent_status', { sessionIds: [child] }))).toContain(
      'idle, its back brief awaits your approval',
    );

    await call('dispatch_agent', { sessionId: child, text: 'Use blue.' });
    const addendum = await until(() => runsOf(child)[1]);
    expect(addendum.prompt).toStartWith('<hub-message>\nThe agent that dispatched you sent an');
    expect(addendum.prompt).toEndWith('\n\nUse blue.');
    expect(addendum.options.hooks?.PreToolUse).toHaveLength(1);
    expect(await reported(2)).toContain('This is a back brief, awaiting your approval');

    await call('dispatch_agent', { sessionId: child, text: '', approve: true });
    const approved = await until(() => runsOf(child)[2]);
    expect(approved.prompt).toStartWith('<hub-message>\nApproved. Start the work.');
    // a work run has no mode restriction: its PreToolUse hooks are the Bash idle guard and the
    // proof setup marker reader, both on Bash
    expect(workRunPreToolUse(approved.options.hooks?.PreToolUse)).toEqual(WORK_RUN_PRE_TOOL_USE);
    expect(await reported(3)).toStartWith(
      '<hub-message>\nAn agent you dispatched has finished its work.',
    );
    // stored: a later message is read from the row, runs unrestricted and is no addendum
    await call('dispatch_agent', { sessionId: child, text: 'And the fence.' });
    const later = await until(() => runsOf(child)[3]);
    expect([later.prompt, workRunPreToolUse(later.options.hooks?.PreToolUse)]).toEqual([
      'And the fence.',
      WORK_RUN_PRE_TOOL_USE,
    ]);
    expect(
      textOf(await call('dispatch_agent', { sessionId: child, text: '', approve: true })),
    ).toBe(
      `Dispatch refused: session ${child} is not waiting for a back brief approval, so there is nothing to approve. Send your message without approve.`,
    );

    // the worker's line has the switch off, so it starts on the task as written
    const plain = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.alpha, text: 'Mow it.' }),
    );
    const plainRun = await until(() => runsOf(plain)[0]);
    expect([plainRun.prompt, workRunPreToolUse(plainRun.options.hooks?.PreToolUse)]).toEqual([
      `Mow it.${TEST_BRIEF_TEXT}`,
      WORK_RUN_PRE_TOOL_USE,
    ]);
    await reported(5);
    release('brief-m');
  });
});

describe('pausing a dispatcher', () => {
  // High tier (the delivery path of a paused session). Bug caught: the pause stopping the run it
  // lands in; a message for a paused session fed into its running run or starting a run, whether
  // the owner's, a report of an agent it dispatched or a nudge; the owner's send left without its
  // `sent`, or carried on resume under another id than that `sent` gave it; held messages dropped,
  // reordered, or starting more than one run when it is resumed.
  test('holds every message once its run ends, acks the owner at once, and resumes them as one run', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE pause-m');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.beta,
        text: 'GATE pause-c',
      }),
    );
    const socket = h.connect(w.user);
    await socket.opened;
    try {
      const managerRows = (pause: string, state?: string): unknown =>
        socket.received.find(
          (m: { type: string; row?: { id: string; pause: string; state: string } }) =>
            m.type === 'rowUpdated' &&
            m.row?.id === manager.sessionId &&
            m.row.pause === pause &&
            (state === undefined || m.row.state === state),
        );
      const acks = (): Array<{ id: string }> =>
        socket.received.filter((m: { type: string }) => m.type === 'sent');
      expect(manager.holdNudge(RUN_NUDGE_MESSAGE)).toBe(false);
      socket.send({ type: 'pause', sessionId: manager.sessionId });
      await until(() => managerRows('pausing'));
      expect(manager.holdNudge(RUN_NUDGE_MESSAGE)).toBe(true);
      socket.send({ type: 'send', sessionId: manager.sessionId, text: 'first, while pausing' });
      const [first] = await until(() => (acks().length === 1 ? acks() : undefined));
      expect([manager.cancelled, manager.sent]).toEqual([false, []]);

      release('pause-m');
      await until(() => managerRows('paused', 'idle'));
      // the child's report comes up while the manager is paused: queued for it in the session's
      // order before its flow goes out, so the owner's next send is handed over after it
      release('pause-c');
      await flowsOn(w.user, socket, 1);
      socket.send({ type: 'send', sessionId: manager.sessionId, text: 'second, while paused' });
      const [, second] = await until(() => (acks().length === 2 ? acks() : undefined));
      const managerRuns = (): Array<Run> =>
        runs.filter((run) => run.sessionId === manager.sessionId);
      expect(managerRuns()).toHaveLength(1);

      socket.send({ type: 'resume', sessionId: manager.sessionId });
      const resumed = await until(() => managerRuns()[1]);
      expect(resumed.blocks).toHaveLength(4);
      expect([resumed.blocks[0], resumed.blocks[1], resumed.blocks[3]]).toEqual([
        RUN_NUDGE_MESSAGE,
        'first, while pausing',
        'second, while paused',
      ]);
      expect(resumed.blocks[2]).toContain(`Session ${child}: finished.`);
      expect(resumed.carried).toHaveLength(4);
      expect([resumed.carried[1], resumed.carried[3]]).toEqual([first?.id, second?.id]);
      expect(new Set([...resumed.carried, resumed.openingId]).size).toBe(5);
      await until(() => (resumed.finished ? true : undefined));
      await h.api(w.user, 'GET', '/api/v1/health');
      expect(managerRuns()).toHaveLength(2);
    } finally {
      await socket.close();
    }
  });
});

describe('pausing down the tree', () => {
  const handoff = {
    state: 'branch feat/cascade at abc1234',
    remaining: 'nothing',
    traps: 'none',
  };

  // A manager over a lead over a tester and a helper, each started with a gate so its run stays open.
  const tree = async (name: string) => {
    const w = await setUp();
    const lead = await extraAgent(w, 'Lead', ['Read', ...HUB_TOOLS]);
    const tester = await extraAgent(w, 'Tester', ['Read']);
    const helper = await extraAgent(w, 'Helper', ['Read']);
    const leadSeat = await seat(w.user, lead);
    await line(w.user, leadSeat, await seat(w.user, tester));
    await line(w.user, leadSeat, await seat(w.user, helper));
    await line(w.user, w.managerSeat, leadSeat);
    const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${name}-m`);
    const managerCall = toolsOf(manager);
    const leadId = dispatched(
      await managerCall('dispatch_agent', {
        agentId: lead,
        projectId: w.alpha,
        text: `GATE ${name}-l`,
      }),
    );
    const leadRun = await until(() => runs.find((run) => run.sessionId === leadId));
    return {
      w,
      lead,
      tester,
      helper,
      manager,
      managerCall,
      leadId,
      leadRun,
      leadCall: toolsOf(leadRun),
    };
  };

  const runsOf = (sessionId: string): Array<Run> =>
    runs.filter((run) => run.sessionId === sessionId);

  // High tier (state machine over stored markers; which sessions a resume wakes). Bug caught: a
  // pause that stops at the first level, or lists a session it did not pause; a session paused on
  // its own woken by the root's resume (or left paused with its marker); a held message below lost
  // or not starting its run on the root's resume; a session below resumed while still held by
  // another root.
  test('pauses every session below at any depth and lists it; the resume wakes only what the pause held', async () => {
    const t = await tree('cas');
    const testerId = dispatched(
      await t.leadCall('dispatch_agent', {
        agentId: t.tester,
        projectId: t.w.alpha,
        text: 'GATE cas-t',
      }),
    );
    const helperId = dispatched(
      await t.leadCall('dispatch_agent', {
        agentId: t.helper,
        projectId: t.w.alpha,
        text: 'GATE cas-h',
      }),
    );
    // the helper is paused on its own, before the manager pauses the lead
    expect(textOf(await t.leadCall('pause_agent', { sessionId: helperId }))).toStartWith(
      `Session ${helperId}: pausing.`,
    );
    const paused = textOf(await t.managerCall('pause_agent', { sessionId: t.leadId }));
    expect(paused).toStartWith(`Session ${t.leadId}: pausing.`);
    expect(paused).toEndWith(`Also paused, below it:\n- ${testerId}: pausing`);
    expect(paused).not.toContain(helperId);
    // a message for the tester while it is pausing waits, and its report waits for the lead
    await t.leadCall('dispatch_agent', { sessionId: testerId, text: 'second' });
    release('cas-t');
    release('cas-h');
    await until(() => (runsOf(testerId)[0]?.finished ? true : undefined));
    expect(textOf(await t.managerCall('agent_status', { sessionIds: [t.leadId] }))).toContain(
      ', pausing:',
    );
    expect(runsOf(testerId)).toHaveLength(1);

    release('cas-l');
    await until(() => (t.leadRun.finished ? true : undefined));
    const resumed = textOf(await t.managerCall('resume_agent', { sessionId: t.leadId }));
    expect(resumed).toContain(
      `Also resumed, below it:\n- ${testerId}: resumed; its 1 message started a new run.`,
    );
    expect(resumed).not.toContain(helperId);
    const second = await until(() => runsOf(testerId)[1]);
    expect(second.prompt).toBe('second');
    // the helper is still paused on its own: a message to it waits
    await t.leadCall('dispatch_agent', { sessionId: helperId, text: 'still held' });
    await h.api(t.w.user, 'GET', '/api/v1/health');
    expect(runsOf(helperId)).toHaveLength(1);
    expect(textOf(await t.leadCall('agent_status', { sessionIds: [helperId] }))).toContain(
      ', paused:',
    );
    release('cas-m');
  });

  // High tier (state machine; the redeploy case). Bug caught: a session dispatched while its
  // dispatcher is paused starting a run; its first message dropped; the root's resume not starting
  // it; the dispatch answer silent about it.
  test('a session dispatched under a paused agent is created paused and starts when the root resumes', async () => {
    const t = await tree('cdp');
    expect(textOf(await t.managerCall('pause_agent', { sessionId: t.leadId }))).toStartWith(
      `Session ${t.leadId}: pausing.`,
    );
    const answer = textOf(
      await t.leadCall('dispatch_agent', {
        agentId: t.tester,
        projectId: t.w.alpha,
        text: 'born paused',
      }),
    );
    const bornId = /^sessionId: (\S+)\nThis agent was created held/.exec(answer)?.[1] ?? '';
    expect(bornId).not.toBe('');
    expect(answer).toContain('resume_agent on the agent that was held releases it');
    await h.api(t.w.user, 'GET', '/api/v1/health');
    expect(runsOf(bornId)).toHaveLength(0);
    const { default: Session } = await import('../database/models/Session');
    const row = await Session.findByPk(bornId);
    expect([row?.paused, row?.pausedBy]).toEqual([true, t.leadId]);

    release('cdp-l');
    await until(() => (t.leadRun.finished ? true : undefined));
    expect(textOf(await t.managerCall('resume_agent', { sessionId: t.leadId }))).toContain(
      `- ${bornId}: resumed; its 1 message started a new run.`,
    );
    expect((await until(() => runsOf(bornId)[0])).prompt).toBe(`born paused${TEST_BRIEF_TEXT}`);
    release('cdp-m');
  });

  // High tier (state machine; a race between a pause and a creation). Bug caught: a child created
  // while its parent's pause write is in flight read the parent as not paused and was stored
  // unpaused, after the cascade's last pass, so it ran and was killed mid-step by a restart drain.
  // The parent's row is locked by a transaction of the test, the pause write waits behind it, and the
  // dispatch is started after that: the child is created only once the pause has written.
  test('a child created while its parent is being paused is born paused and resumes with the root', async () => {
    const t = await tree('rac');
    const { sequelize } = await import('../database/models');
    const { default: Session } = await import('../database/models/Session');
    const { Client } = await import('pg');
    const { pauseSession } = await import('../modules/sessions/pause');
    // the test pool holds three connections, all three in use while the two statements wait, so
    // the waiting is watched over a connection of its own
    const { host, port, username, password, database } = sequelize.config;
    const watcher = new Client({
      host,
      port: Number(port),
      user: username,
      password: password ?? undefined,
      database,
    });
    await watcher.connect();
    const lockWaiters = async (count: number): Promise<void> => {
      for (let tries = 0; ; tries += 1) {
        const { rows } = await watcher.query<{ waiting: number }>(
          `SELECT count(*)::int AS "waiting" FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if ((rows[0]?.waiting ?? 0) >= count) return;
        if (tries > 1000) throw new Error(`fewer than ${count} statements wait on the row lock`);
        await Bun.sleep(2);
      }
    };
    const holder = await sequelize.transaction();
    await Session.findOne({
      where: { id: t.leadId },
      attributes: ['id'],
      transaction: holder,
      lock: holder.LOCK.UPDATE,
    });
    const pausing = pauseSession(t.w.user, t.leadId, { by: 'agent', agentId: 1 });
    await lockWaiters(1);
    const dispatching = t.leadCall('dispatch_agent', {
      agentId: t.tester,
      projectId: t.w.alpha,
      text: 'born in the race',
    });
    await lockWaiters(2);
    await holder.commit();
    await pausing;
    const answer = textOf(await dispatching);
    const bornId = /^sessionId: (\S+)\nThis agent was created held/.exec(answer)?.[1] ?? '';
    expect(bornId).not.toBe('');
    const row = await Session.findByPk(bornId);
    expect([row?.paused, row?.pausedBy]).toEqual([true, t.leadId]);
    await watcher.end();
    await h.api(t.w.user, 'GET', '/api/v1/health');
    expect(runsOf(bornId)).toHaveLength(0);

    release('rac-l');
    await until(() => (t.leadRun.finished ? true : undefined));
    expect(textOf(await t.managerCall('resume_agent', { sessionId: t.leadId }))).toContain(
      `- ${bornId}: resumed; its 1 message started a new run.`,
    );
    expect((await until(() => runsOf(bornId)[0])).prompt).toBe(
      `born in the race${TEST_BRIEF_TEXT}`,
    );
    release('rac-m');
  });

  // High tier (state machine; a race between a resume and the owner's pause). Bug caught: the
  // root's resume released a session below after the owner had paused it on its own, since the release
  // was unconditional and wrote the session unpaused over the owner's pause, starting its held
  // message. The owner's pause lands between the resume's read of its list and its release.
  test("the owner's pause landing after the resume read its list keeps the session paused", async () => {
    const t = await tree('rop');
    const testerId = dispatched(
      await t.leadCall('dispatch_agent', {
        agentId: t.tester,
        projectId: t.w.alpha,
        text: 'GATE rop-t',
      }),
    );
    await t.managerCall('pause_agent', { sessionId: t.leadId });
    await t.leadCall('dispatch_agent', { sessionId: testerId, text: 'waits for the owner' });
    release('rop-t');
    release('rop-l');
    await until(() => (runsOf(testerId)[0]?.finished ? true : undefined));
    await until(() => (t.leadRun.finished ? true : undefined));
    const { default: Session } = await import('../database/models/Session');
    const { pauseSession, resumeHeld } = await import('../modules/sessions/pause');
    const { heldCount } = await import('../modules/sessions/turns');
    // what the resume of the lead read
    const held = await Session.findAll({
      where: { userId: t.w.user, paused: true, pausedBy: t.leadId },
      attributes: ['id', 'agentId'],
    });
    expect(held.map(({ id }) => id)).toEqual([testerId]);
    await pauseSession(t.w.user, testerId, { by: 'agent', agentId: 1 });
    expect(await resumeHeld(t.w.user, t.leadId, held)).toEqual([]);
    const row = await Session.findByPk(testerId);
    expect([row?.paused, row?.pausedBy, heldCount(testerId)]).toEqual([true, null, 1]);
    await h.api(t.w.user, 'GET', '/api/v1/health');
    expect(runsOf(testerId)).toHaveLength(1);
    release('rop-m');
  });

  // High tier (data integrity: ownership of a pause). Bug caught: the cascade marking a session
  // after its hand-off (the old row paused under the root's marker), so the old row, which the
  // owner's message can still bring back, is held by a root that cannot reach it, and the successor
  // is the only session below the root the pause lists.
  test('the pause skips a session that was handed off and holds its successor', async () => {
    const t = await tree('cha');
    const testerId = dispatched(
      await t.leadCall('dispatch_agent', {
        agentId: t.tester,
        projectId: t.w.alpha,
        text: 'GATE cha-t',
      }),
    );
    const { handOffSession } = await import('../modules/sessions/handOff');
    const successor = await handOffSession(t.w.user, testerId, handoff);
    const paused = textOf(await t.managerCall('pause_agent', { sessionId: t.leadId }));
    expect(paused).toContain(`- ${successor.id}: `);
    expect(paused).not.toContain(testerId);
    const { default: Session } = await import('../database/models/Session');
    const [retired, successorRow] = await Promise.all([
      Session.findByPk(testerId),
      Session.findByPk(successor.id),
    ]);
    expect([retired?.paused, retired?.pausedBy]).toEqual([false, null]);
    expect([successorRow?.paused, successorRow?.pausedBy]).toEqual([true, t.leadId]);
    release('cha-t');
    release('cha-l');
    release('cha-m');
  });

  // High tier (data integrity: ownership of a pause). Bug caught: the successor of a paused session
  // running, or not paused under the same root; the sessions the old session's pause held left
  // marked with the retired id, so a resume aimed at the successor wakes nothing.
  test('a hand-off moves the marker to the successor, which is paused too', async () => {
    const t = await tree('cho');
    const testerId = dispatched(
      await t.leadCall('dispatch_agent', {
        agentId: t.tester,
        projectId: t.w.alpha,
        text: 'GATE cho-t',
      }),
    );
    await t.managerCall('pause_agent', { sessionId: t.leadId });
    const { handOffSession } = await import('../modules/sessions/handOff');
    const successor = await handOffSession(t.w.user, t.leadId, handoff);
    const { default: Session } = await import('../database/models/Session');
    const [tester, successorRow] = await Promise.all([
      Session.findByPk(testerId),
      Session.findByPk(successor.id),
    ]);
    expect([tester?.pausedBy, successorRow?.paused, successorRow?.pausedBy]).toEqual([
      successor.id,
      true,
      null,
    ]);
    await h.api(t.w.user, 'GET', '/api/v1/health');
    expect(runsOf(successor.id)).toHaveLength(0);

    release('cho-t');
    release('cho-l');
    const resumed = textOf(await t.managerCall('resume_agent', { sessionId: successor.id }));
    expect(resumed).toContain(
      `Session ${successor.id}: resumed; the 1 message that waited for it started a new run.`,
    );
    expect(resumed).toContain(`- ${testerId}: resumed;`);
    expect((await Session.findByPk(testerId))?.pausedBy).toBeNull();
    release('cho-m');
  });
});

describe('who sent a message, after a reload', () => {
  const at = (second: number): string => `2026-10-31T06:00:0${second}.000Z`;

  // The senders of a session's user messages, as its reloaded transcript gives them.
  const sendersOf = async (user: number, sessionId: string): Promise<Array<Sender | undefined>> => {
    const got = await h.api(user, 'GET', `/api/v1/sessions/${sessionId}/messages`);
    return v
      .parse(TranscriptSchema, got.json)
      .messages.flatMap((entry) =>
        entry.type === 'message' && entry.role === 'user' ? [entry.from] : [],
      );
  };

  // Medium tier (the dispatch flow into the stored transcript). Bug caught: a dispatched session's
  // first message, or a report its dispatcher was sent mid-run, read back as typed by the owner
  // (the page then labels it "You" or guesses the sender), the sender's id lost or swapped for the
  // receiver's, the owner's own message or a hub nudge taken for a session's.
  test('the owner, the hub and each sending session are told apart', async () => {
    const w = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE from-m manage');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'build the page',
      }),
    );
    const worker = await until(() => runs.find((run) => run.sessionId === child));
    // the worker finishes at once, and its report goes into the manager's running turn
    const [wakeUp] = await until(() => (manager.sent.length > 0 ? manager.sent : undefined));
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: manager.sessionId }, [
      {
        type: 'user',
        uuid: manager.openingId,
        timestamp: at(1),
        message: { role: 'user', content: 'GATE from-m manage' },
      },
      {
        type: 'attachment',
        uuid: crypto.randomUUID(),
        timestamp: at(2),
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          prompt: wakeUp,
          source_uuid: manager.sentIds[0],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: at(3),
        message: { role: 'user', content: RUN_NUDGE_MESSAGE },
      },
    ]);
    await sessionStore.append({ projectKey: 'unused', sessionId: child }, [
      {
        type: 'user',
        uuid: worker.openingId,
        timestamp: at(1),
        message: { role: 'user', content: 'build the page' },
      },
    ]);
    expect(await sendersOf(w.user, manager.sessionId)).toEqual([
      { kind: 'user' },
      { kind: 'session', sessionId: child },
      { kind: 'hub' },
    ]);
    expect(await sendersOf(w.user, child)).toEqual([
      { kind: 'session', sessionId: manager.sessionId },
    ]);
    release('from-m');
    await until(() => (manager.finished ? true : undefined));
  });
});

describe('what a follower of a dispatcher sees live', () => {
  // Medium tier (the live feed of a dispatch), and High tier for who receives it (a channel joined
  // on a connection's behalf). Bug caught: a page following the dispatcher missing the dispatched
  // session's first events, because it can only subscribe once the session's row has reached it
  // and the hub does not replay what went out before (seen as a pane that fills in only at the
  // end); the message the dispatcher sent shown only once the turn is over, since no event carried
  // its words or its sender (seen live); and a connection of another user receiving any of it.
  test('gets the dispatched session from its first event, the message it was sent included', async () => {
    const w = await setUp();
    const other = await setUp();
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE live-m manage');
    const follower = h.connect(w.user);
    const stranger = h.connect(other.user);
    await Promise.all([follower.opened, stranger.opened]);
    follower.send({ type: 'subscribe', sessionIds: [manager.sessionId] });
    await follower.next((m) => m.type === 'subscribed');
    stranger.send({ type: 'subscribe', sessionIds: [manager.sessionId] });
    await stranger.next((m) => m.type === 'error');

    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'Patch the gate.',
      }),
    );
    // the follower never subscribes to the child itself: the hub joined it on the follower's behalf
    await follower.next((m) => m.type === 'turnEnd' && m.sessionId === child);
    const childEvents = follower.received
      .filter((m) => m.sessionId === child && m.type !== 'subscribed')
      .map((m) => m.type);
    expect(childEvents).toEqual(['messageDelivered', 'answer', 'turnEnd']);
    const delivered = follower.received.find(
      (m) => m.sessionId === child && m.type === 'messageDelivered',
    );
    expect([delivered.text, delivered.from]).toEqual([
      `Patch the gate.${TEST_BRIEF_TEXT}`,
      { kind: 'session', sessionId: manager.sessionId },
    ]);
    // frames to one socket arrive in order: once the pong is here, anything sent before it is too
    stranger.send({ type: 'ping' });
    await stranger.next((m) => m.type === 'pong');
    expect(stranger.received.filter((m) => m.sessionId === child)).toEqual([]);
    await Promise.all([follower.close(), stranger.close()]);
    release('live-m');
  });
});

describe("the hub tools in an agent's context breakdown", () => {
  // Low tier, named by the brief: the owner reads the breakdown to see what fills an agent's
  // context outside his control. Bug caught: the hub tools' descriptions and schemas missing from
  // it (or shown for an agent without them), measured from another tool set than the one a run
  // serves, or the per-use hub texts (the interrupt note, the wake-up, the question message, the two
  // nudges while they are on) not listed or not counted.
  test('lists the hub tools as served, and the hub texts each use adds', async () => {
    const w = await setUp();
    const manager = await h.api(w.user, 'GET', `/api/v1/agents/${w.manager}`);
    const { items, perUse } = manager.json.contextBreakdown as {
      items: Array<{ kind: string; tokens: number | null; deferred?: boolean }>;
      perUse: Array<{ kind: string; tokens: number | null }>;
    };
    expect(items.find((item) => item.kind === 'hubTools')).toMatchObject({
      tokens: 777 + HUB_TOOLS_REQUEST_TOKENS,
      deferred: true,
    });
    // each set is measured once per process, so the dispatcher's ten and the always-on tools,
    // which every agent has, may have been measured by an earlier test, beside other sets of the
    // same size
    expect(
      measuredHubTools.some(
        (set) =>
          set.length === 10 + alwaysOnHubTools.length && set.includes(DISPATCH_AGENT_DESCRIPTION),
      ),
    ).toBe(true);
    expect(perUse.map((item) => item.kind)).toEqual([
      'interruptNote',
      'wakeUp',
      'question',
      'runNudge',
      'contextNudge',
    ]);
    expect(perUse.every((item) => typeof item.tokens === 'number')).toBe(true);
    // the stub meter counts characters: each nudge is its own measured text plus the CLI's framing
    const { CONTEXT_NUDGE_MESSAGE, RUN_NUDGE_MESSAGE } =
      await import('../modules/sessions/hubMessage');
    const { MID_RUN_MESSAGE_TOKENS } = await import('../modules/claude/context/contextConstants');
    expect(perUse.slice(3).map((item) => item.tokens)).toEqual([
      RUN_NUDGE_MESSAGE.length + MID_RUN_MESSAGE_TOKENS,
      CONTEXT_NUDGE_MESSAGE.length + MID_RUN_MESSAGE_TOKENS,
    ]);

    // line-granted hub tools named on a definition with no seat grant nothing, so the breakdown has
    // only the tools every agent has: a set of just those
    const loner = await extraAgent(w, 'Loner', ['Read', ...HUB_TOOLS]);
    const unseated = await h.api(w.user, 'GET', `/api/v1/agents/${loner}`);
    const plain = unseated.json.contextBreakdown as typeof manager.json.contextBreakdown;
    expect(plain.items.some((item: { kind: string }) => item.kind === 'hubTools')).toBe(true);
    expect(measuredHubTools.some((set) => set.length === alwaysOnHubTools.length)).toBe(true);
    expect(plain.perUse.map((item: { kind: string }) => item.kind)).toEqual([
      'interruptNote',
      'runNudge',
      'contextNudge',
    ]);
    // a nudge switched off is not listed
    await h.api(w.user, 'PATCH', '/api/v1/settings', { runNudgeSeconds: 0 });
    const off = (await h.api(w.user, 'GET', `/api/v1/agents/${loner}`)).json.contextBreakdown;
    await h.api(w.user, 'PATCH', '/api/v1/settings', { runNudgeSeconds: null });
    expect(off.perUse.map((item: { kind: string }) => item.kind)).toEqual([
      'interruptNote',
      'contextNudge',
    ]);
  });

  // Medium tier. Bug caught: a tool group's shared text (the git block) back in the system prompt,
  // where every run pays for it whether or not the agent loads a tool of the group, and where the
  // breakdown would count it up front.
  test('counts no tool group block up front, for an agent that holds a git tool or not', async () => {
    const w = await setUp();
    const gitter = await extraAgent(w, 'Gitter', ['Read', 'mcp__hub__git_status']);
    const hubLabels = async (agentId: number) =>
      (
        (await h.api(w.user, 'GET', `/api/v1/agents/${agentId}/prompt`)).json.items as Array<{
          label: string;
        }>
      )
        .map((item) => item.label)
        .filter((label) => label.startsWith('Hub: '));
    const labels = await hubLabels(gitter);
    expect(labels).toContain('Hub: toolMap');
    expect(labels).not.toContain('Hub: gitTools');
    expect(labels.filter((label) => label.endsWith('Tools'))).toEqual([]);
  });

  // Medium tier. Bug caught: the tool map sent in a run's system prompt but missing from the
  // agent's prompt read (the owner's figure falls short of what the model is sent), or listing a
  // tool the agent does not hold, or leaving out its built-in tools.
  test("the prompt read holds the tool map with a line for each of the agent's tools", async () => {
    const w = await setUp();
    const gitter = await extraAgent(w, 'Mapper', ['Read', 'mcp__hub__git_status']);
    const items = (await h.api(w.user, 'GET', `/api/v1/agents/${gitter}/prompt`)).json
      .items as Array<{ label: string; text: string | null }>;
    const map = items.filter((item) => item.label === 'Hub: toolMap');
    expect(map).toHaveLength(1);
    const text = map[0]?.text ?? '';
    expect(text).toContain('\n- Read: use for ');
    expect(text).toContain('\n- git_status: use for ');
    // an every-agent tool is held too; a tool the agent lacks has no line
    expect(text).toContain('\n- share_image: ');
    expect(text).not.toContain('\n- git_commit: ');
  });

  // Medium tier (the owner reads the text behind each budget bullet). Bug caught: the prompt read
  // composing its text separately from a real turn (so the owner reads text the model was not
  // sent, in another order or with a piece missing), items that differ from the breakdown's in
  // order, label or count, a hub tool shown as a summary instead of its served definition, text
  // invented for what the CLI owns, or a part's wrapper sent but not counted (the system items
  // adding up to less than the text a run is sent).
  test("the prompt read returns the breakdown's items in order with the text a run is sent", async () => {
    const w = await setUp();
    const rule = await h.api(w.user, 'POST', '/api/v1/rules', {
      name: 'Be brief',
      description: 'Keep replies short',
      content: 'Answer in one sentence.',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
    });
    expect(rule.status).toBe(201);
    const runbook = await h.api(w.user, 'POST', '/api/v1/runbooks', {
      name: 'Ship it',
      description: 'How a release goes out',
      content: 'Body the index leaves out.',
    });
    expect(runbook.status).toBe(201);
    const updated = await h.api(w.user, 'PUT', `/api/v1/agents/${w.manager}`, {
      ...agentBody('Manager', ['Read', ...HUB_TOOLS], [w.alpha]),
      ruleIds: [rule.json.id],
      runbookIds: [runbook.json.id],
    });
    expect(updated.status).toBe(200);
    // this test's three rows only: measureMissing would measure every row the earlier tests left
    const { measureAgent, measureRow } = await import('../modules/library/tokenCounts');
    await measureRow('rules', rule.json.id);
    await measureRow('runbooks', runbook.json.id);
    await measureAgent(w.manager);

    const { contextBreakdown } = (await h.api(w.user, 'GET', `/api/v1/agents/${w.manager}`))
      .json as { contextBreakdown: ContextBreakdown };
    const read = await h.api(w.user, 'GET', `/api/v1/agents/${w.manager}/prompt`);
    expect(read.status).toBe(200);
    const items = read.json.items as Array<{
      kind: string;
      label: string;
      tokens: number | null;
      text: string | null;
      note?: string;
    }>;
    expect(items.map(({ kind, label, tokens }) => ({ kind, label, tokens }))).toEqual(
      contextBreakdown.items.map(({ kind, label, tokens }) => ({ kind, label, tokens })),
    );
    expect(items.map((item) => item.kind)).toEqual([
      'tools',
      'hubTools',
      'cli',
      // the hub's blocks: mid-turn messages, writing for the owner, verification, the tool map
      'hub',
      'hub',
      'hub',
      'hub',
      'agent',
      'runbooks',
      'rules',
      // the seat's owner line and its delegate line
      'lineContext',
      'lineContext',
      'environment',
    ]);

    // what a real run of the agent is sent
    const run = await startOwn(w.user, w.manager, w.alpha, 'read the prompt');
    const byKind = (kind: string) => items.filter((item) => item.kind === kind);
    const systemKinds = ['hub', 'agent', 'runbooks', 'rules', 'lineContext'];
    expect(
      items
        .filter((item) => systemKinds.includes(item.kind))
        .map((item) => item.text)
        .join(PROMPT_SEPARATOR),
    ).toBe(
      composeSystemPrompt(
        run.options.systemPrompt,
        run.options.context,
        toolPromptBlocks(run.options.tools),
      ).text,
    );
    // the stub meter counts characters, so the system items must add up to the length of that
    // text, tags and breaks included (one runbook: its break is a blank line, as a join is priced)
    expect(contextBreakdown.complete).toBe(true);
    expect(
      items
        .filter((item) => systemKinds.includes(item.kind))
        .reduce((sum, item) => sum + (item.tokens ?? Number.NaN), 0),
    ).toBe(
      composeSystemPrompt(
        run.options.systemPrompt,
        run.options.context,
        toolPromptBlocks(run.options.tools),
      ).text.length,
    );
    expect(byKind('agent')[0]?.text).toBe(
      '<agent-definition>\nYou are Manager.\n</agent-definition>',
    );
    expect(byKind('rules')[0]?.text).toContain('Answer in one sentence.');

    const hubText = byKind('hubTools')[0]?.text ?? '';
    for (const definition of run.options.hubTools?.tools ?? []) {
      expect(hubText).toContain(`mcp__hub__${definition.name}`);
      expect(hubText).toContain(definition.description);
    }
    expect(hubText).toContain('Input schema:');

    // the names only; the CLI owns the schemas, and says so
    expect(byKind('tools')[0]).toMatchObject({ text: 'Read' });
    expect(byKind('tools')[0]?.note).toContain('Claude Code CLI');
    for (const owned of [...byKind('cli'), ...byKind('environment')]) {
      expect(owned.text).toBeNull();
      expect(owned.note).toBeString();
    }
  });

  // Medium tier (session start and its breakdown). Bug caught: the hub's text about a seat's
  // delegate lines missing from a started session's prompt, or from its breakdown or its token
  // count; a seat told to end with the closing checklist when its delegator's line has the switch
  // off, or not told which dispatching agent wants it; or a later chart edit not reaching a session
  // already started with its next message (the text as a note, the tools as the ones it is served),
  // the two disagreeing, or its breakdown not following. Owner line: a seat with one not told who it
  // reports to, by the owner's name, or told it before the line is drawn. Wrapper: a block sent
  // outside its tag, or one stored with its `## title` line (a session started before the tags) read
  // with the heading beside the tag, or no longer read.
  test('a started session is sent the text about its own delegate lines and is told the chart changed with its next message', async () => {
    const w = await setUp();
    const breakdownOf = async (sessionId: string): Promise<ContextBreakdown> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}/context-breakdown`))
        .json as ContextBreakdown;
    const lineText = (run: Run): string | undefined =>
      run.options.context.find((part) => part.source === 'lineContext' && part.kind === 'delegate')
        ?.text;

    const first = await startOwn(w.user, w.manager, w.alpha, 'GATE line-first');
    const original = lineText(first) ?? '';
    expect(original).toContain(`- Worker (agentId ${w.worker})`);
    const before = await breakdownOf(first.sessionId);
    // stored as the body alone; the tag is put around it when the prompt is composed
    const body = before.lineContext[0]?.text ?? '';
    expect(body).not.toStartWith('##');
    expect(original).toBe(`<can-dispatch>\n${body}\n</can-dispatch>`);
    expect(before.lineContext[0]).toEqual({
      kind: 'delegate',
      title: 'Agents you can dispatch',
      text: body,
      tokens: body.length,
    });
    // a seat with delegate lines is also told its agents may ask it questions
    expect(before.lineContext.map((block) => block.kind)).toEqual(['delegate', 'answer']);
    // a seat dispatched from above is told its closing reply is a done / not done checklist, and
    // which agent wants it; with the line's switch off it is told nothing about its closing reply
    const debriefOf = async (): Promise<string | undefined> =>
      (
        (await h.api(w.user, 'GET', `/api/v1/agents/${w.worker}`)).json
          .contextBreakdown as ContextBreakdown
      ).lineContext.find((block) => block.kind === 'debrief')?.text;
    const debrief = await debriefOf();
    expect(debrief).toContain(`- Manager (agentId ${w.manager})`);
    expect(debrief).toContain('the items you have done and the items you have not done');
    const { lines } = (await h.api(w.user, 'GET', '/api/v1/org')).json as OrgChartView;
    const workerLine = lines.find((drawn) => drawn.toSeatId === w.workerSeat)?.id;
    await h.api(w.user, 'PATCH', `/api/v1/org/lines/${workerLine}`, { closingChecklist: false });
    expect(await debriefOf()).toBeUndefined();
    // the stub meter counts characters, and the item adds the one join to the part before it
    const item = before.items.find((candidate) => candidate.kind === 'lineContext');
    expect(item?.tokens).toBe(original.length + PROMPT_SEPARATOR.length);
    expect(before.upFrontTokens).toBe(
      before.items.reduce(
        (sum, candidate) => sum + (candidate.deferred === true ? 0 : (candidate.tokens ?? 0)),
        0,
      ),
    );

    // a second delegate line and a consult line, then a new session and a resumed one
    const tester = await extraAgent(w, 'Tester', ['Read']);
    const testerSeat = await seat(w.user, tester);
    await line(w.user, w.managerSeat, testerSeat);
    await line(w.user, w.managerSeat, testerSeat, 'consult');
    // and the owner draws a line to the manager's seat
    const ownerLine = await h.api(w.user, 'POST', '/api/v1/org/owner-lines', {
      seatId: w.managerSeat,
    });
    expect(ownerLine.status).toBe(201);
    release('line-first');
    await until(() => (first.finished ? true : undefined));
    // a session started before the tags stored its blocks with their `## title` line
    const { default: Session } = await import('../database/models/Session');
    await Session.update(
      {
        lineContext: before.lineContext.map((block) => ({
          ...block,
          text: `## ${block.title}\n\n${block.text}`,
        })),
      },
      { where: { id: first.sessionId } },
    );
    const second = await startOwn(w.user, w.manager, w.alpha, 'GATE line-second');
    expect(lineText(second)).toContain(`- Tester (agentId ${tester})`);

    // the old-style block is read as the one wrapped part, its heading not repeated
    const reread = await breakdownOf(first.sessionId);
    expect(reread.lineContext[0]?.text).toBe(`## Agents you can dispatch\n\n${body}`);
    expect(reread.items.find((candidate) => candidate.kind === 'lineContext')?.tokens).toBe(
      item?.tokens,
    );

    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'send', sessionId: first.sessionId, text: 'GATE line-again' });
    const resumed = await until(() =>
      runs.find((run) => String(run.prompt).startsWith('GATE line-again')),
    );
    await socket.close();
    // the chart's change reaches the session as a note with its message, and the tools it is
    // served follow the chart too
    expect(String(resumed.prompt)).toContain(
      'Your org chart text "Agents you can dispatch" now reads:',
    );
    expect(String(resumed.prompt)).toContain(`- Tester (agentId ${tester})`);
    expect(second.options.hubTools?.names).toContain('mcp__hub__consult_agent');
    expect(first.options.hubTools?.names).not.toContain('mcp__hub__consult_agent');
    expect(resumed.options.hubTools?.names).toEqual(second.options.hubTools?.names);
    // and the breakdown shows what it was last given
    const refreshed = (await breakdownOf(first.sessionId)).lineContext;
    expect(refreshed.find((block) => block.kind === 'delegate')?.text).toContain('Tester');
    const stored = (await breakdownOf(second.sessionId)).lineContext;
    expect(stored.find((block) => block.kind === 'delegate')?.text).toContain('Tester');
    const { default: User } = await import('../database/models/User');
    const name = (await User.findByPk(w.user))?.name ?? '';
    expect(stored[0]).toMatchObject({ kind: 'owner', title: 'Who you report to' });
    expect(stored[0]?.text).toBe(
      [
        `You report to ${name}, the person who owns this hub. Call them ${name}.`,
        `When ${name} starts you directly, do the task you were given and nothing wider.`,
        'You report up; you never assign work up.',
      ].join('\n'),
    );
    release('line-second');
    release('line-again');
  });

  // Medium tier (the chain of command text). Bug caught: a seat not told its chain above it nearest
  // first, with what each seat is for; an ancestor's consult partner (the PM) left out, so the seat
  // cannot name who a question should be escalated to; a sibling leaked into the chain, or the
  // seat told it can reach more than its dispatcher; a top seat given a chain; a leader's delegate
  // list without what its delegates are for; under two leaders, either one written as out of
  // reach (it may be the one that dispatched the session), the dispatcher named as one of them, a
  // seat above only one branch counted as reachable, or the owner missed because the branch with the
  // owner's line is not the highest one.
  test('a seat is told its chain of command above it with descriptions, and the top seat is not', async () => {
    const w = await setUp();
    const described = async (name: string, description: string): Promise<number> => {
      const created = await h.api(w.user, 'POST', '/api/v1/agents', {
        ...agentBody(name, ['Read', ...HUB_TOOLS], [w.alpha]),
        description,
      });
      expect(created.status).toBe(201);
      return created.json.id as number;
    };
    const [architect, builder, sibling, pm] = await Promise.all([
      described('Architect', 'Designs the system and rules on structure'),
      described('Builder', 'Writes the code to the architect design'),
      described('Sibling', 'Writes the docs'),
      described('Pm', 'Owns the roadmap and priorities'),
    ]);
    const architectSeat = await seat(w.user, architect);
    const builderSeat = await seat(w.user, builder);
    await line(w.user, w.managerSeat, architectSeat);
    await line(w.user, architectSeat, builderSeat);
    await line(w.user, architectSeat, await seat(w.user, sibling));
    await line(w.user, await seat(w.user, pm), architectSeat, 'consult');
    const blockOf = (run: Run, kind: string): string | undefined =>
      run.options.context.find((part) => part.source === 'lineContext' && part.kind === kind)?.text;

    const chain = blockOf(await startOwn(w.user, builder, w.alpha, 'chain builder'), 'chain');
    expect(chain).toBeDefined();
    const text = chain ?? '';
    expect(text.indexOf('Architect (agentId')).toBeGreaterThan(-1);
    expect(text.indexOf('Architect (agentId')).toBeLessThan(text.indexOf('Manager (agentId'));
    expect(text).toContain('Designs the system and rules on structure');
    expect(text).toContain('Architect can consult: Pm (Owns the roadmap and priorities)');
    expect(text).toContain('ask_agent reaches it, and only it');
    expect(text).not.toContain('Sibling');
    // one leader: the wording every chain has had, word for word
    expect(text).toBe(
      [
        '<chain-of-command>',
        'Above you, nearest first:',
        '',
        `- Architect (agentId ${architect}) (Designs the system and rules on structure): your dispatcher. ask_agent reaches it, and only it.`,
        `- Manager (agentId ${w.manager}): not reachable by you.`,
        '',
        'Architect can consult: Pm (Owns the roadmap and priorities)',
        '',
        'Your chain is how a question travels. When something looks outside your remit or past ' +
          "your dispatcher's authority, ask your dispatcher with ask_agent and name who it should " +
          "be escalated to: an agent above it, or one of those agents' consult partners. Never try " +
          'to contact anyone but your dispatcher. When the agent that called you tells you to ' +
          'escalate to someone you cannot reach, put the question to your dispatcher and name that ' +
          'someone.',
        '</chain-of-command>',
      ].join('\n'),
    );

    expect(
      blockOf(await startOwn(w.user, w.manager, w.alpha, 'chain manager'), 'chain'),
    ).toBeUndefined();
    expect(
      blockOf(await startOwn(w.user, architect, w.alpha, 'chain architect'), 'delegate'),
    ).toContain(`- Builder (agentId ${builder}): Writes the code to the architect design`);

    // two leaders: the Auditor sits under the Architect (itself under the Manager) and under
    // Lead2, which has the owner's line and no leader. Either leader may be the one that started
    // the session, so neither is written as out of reach; the Manager, above only the Architect,
    // is; and Lead2 being a top with an owner line is enough for the owner to be at the top.
    const lead2 = await described('Lead2', 'Runs the second team');
    const auditor = await described('Auditor', 'Checks the work of both teams');
    const lead2Seat = await seat(w.user, lead2);
    const auditorSeat = await seat(w.user, auditor);
    await line(w.user, architectSeat, auditorSeat);
    await line(w.user, lead2Seat, auditorSeat);
    const none = blockOf(await startOwn(w.user, auditor, w.alpha, 'chain auditor none'), 'chain');
    expect(none).not.toContain('owner of this hub');
    expect(
      (await h.api(w.user, 'POST', '/api/v1/org/owner-lines', { seatId: lead2Seat })).status,
    ).toBe(201);
    const two = blockOf(await startOwn(w.user, auditor, w.alpha, 'chain auditor'), 'chain') ?? '';
    expect(two).toContain(
      `- Architect (agentId ${architect}) (Designs the system and rules on structure): may dispatch you.`,
    );
    expect(two).toContain(`- Lead2 (agentId ${lead2}) (Runs the second team): may dispatch you.`);
    expect(two).toContain(`- Manager (agentId ${w.manager}): not reachable by you.`);
    expect(two.match(/not reachable by you/g)).toHaveLength(1);
    expect(two).not.toContain('your dispatcher. ask_agent');
    expect(two).toContain('ask_agent reaches it and only it');
    expect(two).toContain('- The owner of this hub is at the top of the chain.');
    expect(two).toContain('Architect can consult: Pm (Owns the roadmap and priorities)');
  });
});

describe('handing a session over', () => {
  // The owner's hand-over (sessions/handover.ts), through the real HTTP layer.
  const handOver = async (user: number, sessionId: string, toSessionId: string, note = 'Over.') =>
    h.api(user, 'POST', `/api/v1/sessions/${sessionId}/handover`, { toSessionId, note });

  // A stored mode no owner-started session can reach through the hub, written to test its refusal.
  const storeMode = async (sessionId: string, mode: SessionMode): Promise<void> => {
    const { default: Session } = await import('../database/models/Session');
    await Session.update({ mode }, { where: { id: sessionId } });
  };

  // The sessions the refusal rules, the receivers list and the 404s read, seeded once. Each case
  // only reads them, except 'handee', which the one case that hands a session over owns.
  const seeded = async () => {
    const [w, other] = await Promise.all([setUp(), setUp()]);
    const [boss, helper] = await Promise.all([
      extraAgent(w, 'Boss', ['Read', ...HUB_TOOLS]),
      extraAgent(w, 'Helper', ['Read']),
    ]);
    const [bossSeat, helperSeat] = await Promise.all([seat(w.user, boss), seat(w.user, helper)]);
    // started before its seat had a line: its hub tools are worked out again with each message, so
    // it can still be handed a session
    const early = await startOwn(w.user, boss, w.alpha, 'ho-boss');
    await line(w.user, bossSeat, helperSeat);
    const [helped, manager, own, handee, consult, brief, foreign] = await Promise.all([
      startOwn(w.user, helper, w.alpha, 'ho-helped'),
      startOwn(w.user, w.manager, w.alpha, 'GATE ho-table'),
      startOwn(w.user, w.worker, w.alpha, 'ho-own'),
      startOwn(w.user, w.worker, w.alpha, 'ho-handee'),
      startOwn(w.user, w.worker, w.alpha, 'ho-consult'),
      startOwn(w.user, w.manager, w.alpha, 'ho-brief'),
      startOwn(other.user, other.manager, other.alpha, 'ho-foreign'),
    ]);
    await Promise.all([
      storeMode(consult.sessionId, 'consult'),
      storeMode(brief.sessionId, 'brief'),
    ]);
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'ho-child',
      }),
    );
    return { w, other, early, helped, manager, own, handee, consult, brief, foreign, child };
  };
  let s: Awaited<ReturnType<typeof seeded>>;
  beforeAll(async () => {
    s = await seeded();
  });
  afterAll(() => {
    release('ho-table');
  });

  const LOOP = 'That would make a loop: the receiving session is this session or one below it.';
  const NO_SESSION = 'No such session';

  // High tier (who may reach whom, and a write to a session's parent). Bug caught, one row each: a
  // session handed over that an agent dispatched, or that is not a work session; a receiver that is
  // not a work session, sits below the session (a loop, itself included) or has no delegate line to
  // it; another user's session or receiver told apart from a missing one.
  const refusals: ReadonlyArray<
    readonly [string, () => readonly [number, string, string], string]
  > = [
    [
      'a session an agent dispatched',
      () => [s.w.user, s.child, s.manager.sessionId],
      "This session already has a dispatcher: an agent started it, so it is that agent's.",
    ],
    [
      'a session that is not a work session',
      () => [s.w.user, s.consult.sessionId, s.manager.sessionId],
      'This session is not a work session.',
    ],
    [
      'a receiver that is not a work session',
      () => [s.w.user, s.own.sessionId, s.brief.sessionId],
      'The receiving session is not a work session.',
    ],
    [
      'a session handed to itself',
      () => [s.w.user, s.manager.sessionId, s.manager.sessionId],
      LOOP,
    ],
    ['a session handed to one below it', () => [s.w.user, s.manager.sessionId, s.child], LOOP],
    [
      'a receiver with no delegate line to the session',
      () => [s.w.user, s.manager.sessionId, s.own.sessionId],
      "The receiving session's agent has no delegate line to this session's agent in the org chart.",
    ],
  ];
  test.each(refusals)('refuses %s with its reason', async (_why, pick, error) => {
    const [user, sessionId, to] = pick();
    const answer = await handOver(user, sessionId, to);
    expect([answer.status, answer.json.error]).toEqual([409, error]);
  });

  // High tier. Bug caught: another user's session or receiver answered like a session that exists
  // (409 or 200), so ids could be probed across users; an empty note accepted; a take-back of a
  // session not handed over accepted.
  test("answers 404 for another user's session or receiver, 400 for an empty note, 409 for a take-back not handed over", async () => {
    const foreignSession = await handOver(s.other.user, s.own.sessionId, s.manager.sessionId);
    expect([foreignSession.status, foreignSession.json.error]).toEqual([404, NO_SESSION]);
    const foreignReceiver = await handOver(s.w.user, s.own.sessionId, s.foreign.sessionId);
    expect([foreignReceiver.status, foreignReceiver.json.error]).toEqual([404, NO_SESSION]);
    expect((await handOver(s.w.user, s.consult.sessionId, s.manager.sessionId, '  ')).status).toBe(
      400,
    );
    const notHanded = await h.api(s.w.user, 'DELETE', `/api/v1/sessions/${s.child}/handover`);
    expect([notHanded.status, notHanded.json.error]).toEqual([
      409,
      'This session is not handed over.',
    ]);
  });

  // High tier. Bug caught: a session that passes every rule refused, or handed over twice (a second
  // hand-over replacing the first receiver). Owns the 'handee' session, which no other case reads.
  test('hands an eligible session over once and refuses a second hand-over', async () => {
    const first = await handOver(s.w.user, s.handee.sessionId, s.manager.sessionId);
    expect(first.status).toBe(200);
    const second = await handOver(s.w.user, s.handee.sessionId, s.manager.sessionId);
    expect([second.status, second.json.error]).toEqual([
      409,
      'This session is already handed over.',
    ]);
  });

  // High tier. Bug caught: the receivers list disagreeing with the gate, by listing a session the
  // gate refuses, hiding one it accepts, or showing another user's sessions.
  test('lists exactly the sessions that pass', async () => {
    const listed = async (user: number, sessionId: string) =>
      h.api(user, 'GET', `/api/v1/sessions/${sessionId}/handover-receivers`);
    expect((await listed(s.w.user, s.own.sessionId)).json).toEqual({
      receivers: [
        {
          sessionId: s.manager.sessionId,
          title: 'GATE ho-table',
          agentId: s.w.manager,
          agentName: 'Manager',
          state: 'running',
        },
      ],
    });
    // a session started before its agent's line was drawn qualifies: the line grants the tools
    const early = (await listed(s.w.user, s.helped.sessionId)).json.receivers;
    expect(early.map((receiver: { sessionId: string }) => receiver.sessionId)).toEqual([
      s.early.sessionId,
    ]);
    expect((await listed(s.other.user, s.own.sessionId)).status).toBe(404);
  });

  // High tier (a write to who reaches a session). Bug caught: the receiver not told, or told
  // without the session, its agent, its project or the note; the receiver's own tools not reaching
  // what it was handed; a handed session dropped from the owner's top-level list or missing under
  // the receiver; the handed session's row not pushed; only the first of its reports reaching the
  // receiver (the owner's own messages set no dispatcher).
  test('the receiver is told once, reaches the session and gets its reports', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE ho-flow');
    const own = await startOwn(w.user, w.worker, w.alpha, 'Fix the fence.');
    // its first run settles before the hand-over, so its report is nobody's
    await until(() => (own.finished ? true : undefined));
    await h.api(w.user, 'GET', '/api/v1/health');
    const handed = await handOver(w.user, own.sessionId, manager.sessionId, 'Finish the gate.');
    expect([handed.status, handed.json.handedTo, handed.json.parentSessionId]).toEqual([
      200,
      manager.sessionId,
      manager.sessionId,
    ]);
    const note = await until(() => manager.sent[0]);
    expect(note).toStartWith(
      `<hub-message>\nThe user handed you a session they started: session ${own.sessionId} "Fix the fence.", agent Worker, in project alpha.`,
    );
    expect(note).toEndWith("The user's note:\nFinish the gate.\n</hub-message>");
    await socket.next(
      (m) => m.type === 'rowUpdated' && m.row.id === own.sessionId && m.row.handedTo !== null,
    );

    const call = toolsOf(manager);
    expect(textOf(await call('agent_status', { sessionIds: [own.sessionId] }))).toStartWith(
      `Session ${own.sessionId} "Fix the fence.": `,
    );
    const topLevel = await h.api(w.user, 'GET', '/api/v1/sessions?topLevel=true');
    expect(topLevel.json.map((view: SessionView) => [view.id, view.handedTo]).toSorted()).toEqual(
      [
        [manager.sessionId, null],
        [own.sessionId, manager.sessionId],
      ].toSorted(),
    );
    const children = await h.api(w.user, 'GET', `/api/v1/sessions/${manager.sessionId}/children`);
    expect(children.json.map((view: SessionView) => view.id)).toEqual([own.sessionId]);

    // its closing replies report up, after the receiver's message and after the owner's alike
    await call('dispatch_agent', { sessionId: own.sessionId, text: 'Next step.' });
    expect(await until(() => manager.sent[1])).toContain('done: Next step.');
    socket.send({ type: 'send', sessionId: own.sessionId, text: 'Owner step.' });
    expect(await until(() => manager.sent[2])).toContain('done: Owner step.');
    await socket.close();
    release('ho-flow');
  });

  // High tier (the receiver must be told). Bug caught: a receiver that has not run since the hub
  // started, so the hub holds nothing of it, losing the note to a console warning instead of being
  // woken by it; or that run's events not published to the session's channel, which no connection
  // was subscribed to by the hub.
  test('a receiver idle since the hub started is woken by the note on its channel', async () => {
    const w = await setUp();
    const own = await startOwn(w.user, w.worker, w.alpha, 'Mend the wall.');
    // the receiver as a restart leaves it: its row stored, nothing of it in the hub's memory
    const { default: Session } = await import('../database/models/Session');
    const { grantedHubTools } = await import('../modules/org/reach');
    const stored = await Session.findByPk(own.sessionId);
    const receiver = await Session.create({
      id: crypto.randomUUID(),
      accountId: stored?.accountId ?? 0,
      userId: w.user,
      agentId: w.manager,
      projectId: w.alpha,
      title: 'Idle manager',
      lineContext: [],
      grantedHubTools: await grantedHubTools(w.user, w.manager, null),
      mode: 'work',
    });
    await storeConversationMarker(receiver.id);
    // a client following the receiver, as the owner's open view of it does
    const socket = h.connect(w.user);
    await socket.opened;
    socket.send({ type: 'subscribe', sessionIds: [receiver.id] });
    await socket.next((m) => m.type === 'subscribed');

    expect((await handOver(w.user, own.sessionId, receiver.id, 'Take the wall.')).status).toBe(200);
    const woken = await until(() => runs.find((run) => run.sessionId === receiver.id));
    expect(woken.prompt).toEndWith("The user's note:\nTake the wall.\n</hub-message>");
    const answered = await socket.next((m) => m.type === 'answer' && m.sessionId === receiver.id);
    expect(answered.text).toStartWith('done: <hub-message>');
    await socket.close();
  });

  // High tier (a write to who reaches a session). Bug caught: a take-back that leaves the session
  // reachable by the receiver or listed under it; one that stops the session's own run; the
  // receiver's wait on it left hanging or ended without the take-back's report; no failure flow
  // to the receiver, or a flow sent for the hand-over's note; a question the session asked the
  // receiver left open, so its ask_agent blocks until the hub tool cap, or one whose withdrawal is
  // told as the generic "did not answer" / "had not reached", so the asker retries a dead line.
  test("taking it back ends the receiver's wait and its reach", async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE back-m');
    const own = await startOwn(w.user, w.worker, w.alpha, 'GATE back-w');
    expect((await handOver(w.user, own.sessionId, manager.sessionId)).status).toBe(200);
    const call = toolsOf(manager);
    const waited = call('wait_for_agents', { sessionIds: [own.sessionId] });
    const managerView = async (): Promise<SessionView> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${manager.sessionId}`)).json as SessionView;
    let view = await managerView();
    while (view.state !== 'waiting') view = await managerView();

    const back = await h.api(w.user, 'DELETE', `/api/v1/sessions/${own.sessionId}/handover`);
    expect([back.status, back.json.handedTo, back.json.parentSessionId]).toEqual([200, null, null]);
    expect(textOf(await waited)).toBe(
      `Session ${own.sessionId}: stopped before it finished. Ran 0 s, used 0 tokens (input 0, output 0, cache read 0, cache write 0).\nIts closing reply:\ntaken back by its owner; it is no longer yours`,
    );
    expect(await flowsOn(w.user, socket, 1)).toEqual([
      [own.sessionId, manager.sessionId, 'delegate', 'failure'],
    ]);
    expect(textOf(await call('agent_status', { sessionIds: [own.sessionId] }))).toBe(
      'Status refused: No such session',
    );
    const children = await h.api(w.user, 'GET', `/api/v1/sessions/${manager.sessionId}/children`);
    expect([own.cancelled, children.json]).toEqual([false, []]);

    // handed over again, it asks the receiver; taking it back withdraws the question
    expect((await handOver(w.user, own.sessionId, manager.sessionId)).status).toBe(200);
    const asking = toolsOf(own)('ask_agent', { text: 'Which wall?' });
    await until(() => manager.sent.find((message) => message.includes('Which wall?')));
    await h.api(w.user, 'DELETE', `/api/v1/sessions/${own.sessionId}/handover`);
    expect(textOf(await asking)).toStartWith(
      'No answer: your owner took you back from the agent that dispatched you',
    );
    await socket.close();
    release('back-w');
    release('back-m');
  });
});

describe('a session with no project', () => {
  // Starts the agent with no project over a socket of the user's and answers the session's id.
  const startNoProject = async (socket: SocketClient, agentId: number, text: string) => {
    socket.send({ type: 'send', agentId, text });
    const sent = await socket.next((m) => m.type === 'sent');
    return sent.sessionId as string;
  };

  const gone = async (path: string): Promise<true> =>
    until(() => (existsSync(path) ? undefined : true));

  // Medium tier (the no-project flow). Bug caught: a send with an agent and no project refused, or
  // stored with a project or without the flag; a run started in anything but the session's own
  // scratch folder, or before that folder exists; a folder left behind when the run closes, or one
  // the next run finds what the last run left in; a second message that starts a fresh conversation
  // or works in another folder instead of resuming in the same one.
  test('runs each turn in an empty scratch folder of its own, removed after it, and resumes there', async () => {
    const w = await setUp();
    const socket = h.connect(w.user);
    await socket.opened;
    const sessionId = await startNoProject(socket, w.manager, 'GATE np-1 plan');
    const folder = join(h.workspaceRoot, '.scratch', sessionId);
    const first = await until(() => runs.find((run) => run.sessionId === sessionId));
    expect([first.resume, first.options.cwd, readdirSync(folder)]).toEqual([false, folder, []]);
    const view = await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`);
    expect([view.json.projectId, view.json.noProject]).toEqual([null, true]);
    writeFileSync(join(folder, 'left-behind.txt'), 'from the first run');
    release('np-1');
    await gone(folder);

    socket.send({ type: 'send', sessionId, text: 'GATE np-2 again' });
    const second = await until(() => runs.find((run) => run.prompt === 'GATE np-2 again'));
    expect([second.sessionId, second.resume, second.options.cwd, readdirSync(folder)]).toEqual([
      sessionId,
      true,
      folder,
      [],
    ]);
    release('np-2');
    await gone(folder);
    await socket.close();
  });

  // High tier (confinement, and the orphan a no-project session must never be taken for). Bug
  // caught, one row each: a session whose project was deleted (an orphan) that consults, which
  // would put a consultant in a scratch folder meant only for a no-project session; a lead a
  // no-project session dispatches run anywhere but the project it was dispatched into; a projectId
  // with no agentId accepted; an orphan resumed in a scratch folder instead of refused. No refusal
  // starts a run.
  test('refuses what needs a project, and still refuses a session whose project is gone', async () => {
    const w = await setUp();
    const adviser = await extraAgent(w, 'Adviser', ['Read']);
    await line(w.user, w.managerSeat, await seat(w.user, adviser), 'consult');
    const socket = h.connect(w.user);
    await socket.opened;
    await startNoProject(socket, w.manager, 'GATE np-c chief');
    const call = toolsOf(await until(() => runs.find((run) => run.prompt === 'GATE np-c chief')));
    // a manager too, so the orphan holds the consult_agent its seat's line grants
    const orphan = await startOwn(w.user, w.manager, w.alpha, 'np-o manager');
    await until(() => (orphan.finished ? true : undefined));
    const { default: Session } = await import('../database/models/Session');
    // what deleting its project does to the row (migration 17's foreign key)
    await Session.update({ projectId: null }, { where: { id: orphan.sessionId } });
    const before = runs.length;

    expect(
      textOf(await toolsOf(orphan)('consult_agent', { agentId: adviser, text: 'which file?' })),
    ).toBe('Consult refused: your session has no project for a consultant to read.');
    socket.send({ type: 'send', projectId: w.alpha, text: 'no agent' });
    expect((await socket.next((m) => m.type === 'error')).message).toBe(
      'A new session needs an agentId',
    );
    socket.send({ type: 'send', sessionId: orphan.sessionId, text: 'still there?' });
    expect(
      (
        await socket.next(
          (m) => m.type === 'error' && m.message !== 'A new session needs an agentId',
        )
      ).message,
    ).toBe("This session's agent or project no longer exists");
    expect(runs.length).toBe(before);
    expect(existsSync(join(h.workspaceRoot, '.scratch', orphan.sessionId))).toBe(false);

    const lead = dispatched(
      await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE np-w' }),
    );
    const beta = await h.api(w.user, 'GET', `/api/v1/projects/${w.beta}`);
    expect((await until(() => runs.find((run) => run.sessionId === lead))).options.cwd).toBe(
      beta.json.workspacePath,
    );
    release('np-w');
    release('np-c');
    await socket.close();
  });

  // Medium tier (a hub dispatch). Bug caught: dispatch_agent with no projectId refused, or the
  // agent stored with a project or without the noProject flag, not the dispatcher's child, run
  // anywhere but its own scratch folder, or that folder left behind when the run closes.
  test('a dispatch with no projectId starts the agent with no project, in a scratch folder', async () => {
    const w = await setUp();
    const chief = await startOwn(w.user, w.manager, w.alpha, 'GATE np-dc chief');
    const worker = dispatched(
      await toolsOf(chief)('dispatch_agent', { agentId: w.worker, text: 'GATE np-dw work' }),
    );
    const folder = join(h.workspaceRoot, '.scratch', worker);
    const run = await until(() => runs.find((candidate) => candidate.sessionId === worker));
    const view = await h.api(w.user, 'GET', `/api/v1/sessions/${worker}`);
    expect([
      view.json.projectId,
      view.json.noProject,
      view.json.parentSessionId,
      run.options.cwd,
    ]).toEqual([null, true, chief.sessionId, folder]);
    release('np-dw');
    await gone(folder);
    release('np-dc');
  });

  // Medium tier (the consult flow). Bug caught: a consult from a no-project session refused, or its
  // consultant stored with a project or without the noProject flag, not the asker's child, not in
  // consult mode, writable, given hub tools, or run anywhere but its own scratch folder; a
  // specialist not attached to the asker's project failing to launch, or attached to it for the
  // consult, instead of running with no project.
  test('a consult from a no-project session starts a read-only consultant with no project', async () => {
    const w = await setUp();
    const adviser = await extraAgent(w, 'Adviser', ['Read', 'Write', ...HUB_TOOLS]);
    await line(w.user, w.managerSeat, await seat(w.user, adviser), 'consult');
    const socket = h.connect(w.user);
    await socket.opened;
    const asker = await startNoProject(socket, w.manager, 'GATE np-k chief');
    const call = toolsOf(await until(() => runs.find((run) => run.sessionId === asker)));
    const consultant = dispatched(
      await call('consult_agent', { agentId: adviser, text: 'which file?' }),
    );
    const folder = join(h.workspaceRoot, '.scratch', consultant);
    const first = await until(() => runs.find((run) => run.sessionId === consultant));
    expect(first.prompt).toStartWith(
      '<hub-message>\nYou are a read-only consultant. The agent Manager',
    );
    expect(first.prompt).toEndWith('\n\nwhich file?');
    expect([first.options.cwd, first.options.readOnlyProject, first.options.hubTools]).toEqual([
      folder,
      true,
      undefined,
    ]);
    const view = await h.api(w.user, 'GET', `/api/v1/sessions/${consultant}`);
    expect([
      view.json.projectId,
      view.json.noProject,
      view.json.mode,
      view.json.parentSessionId,
      view.json.title,
    ]).toEqual([null, true, 'consult', asker, 'Adviser: which file?']);
    await gone(folder);
    release('np-k');
    await socket.close();

    const specialist = (
      await h.api(w.user, 'POST', '/api/v1/agents', agentBody('Specialist', ['Read'], []))
    ).json.id as number;
    await line(w.user, w.managerSeat, await seat(w.user, specialist), 'consult');
    const lead = await startOwn(w.user, w.manager, w.alpha, 'GATE np-s lead');
    const lone = dispatched(
      await toolsOf(lead)('consult_agent', { agentId: specialist, text: 'what is a monad?' }),
    );
    const lonely = await until(() => runs.find((run) => run.sessionId === lone));
    expect([lonely.options.cwd, lonely.options.readOnlyProject]).toEqual([
      join(h.workspaceRoot, '.scratch', lone),
      true,
    ]);
    expect(lonely.prompt).toContain('You have no project files');
    const loneView = await h.api(w.user, 'GET', `/api/v1/sessions/${lone}`);
    expect([
      loneView.json.projectId,
      loneView.json.noProject,
      loneView.json.parentSessionId,
    ]).toEqual([null, true, lead.sessionId]);
    release('np-s');
  });
});

describe('handing a session off to a successor', () => {
  const handoff = {
    state: 'branch feat/old at abc1234, pushed; tests green',
    remaining: 'wire the settings page',
    traps: 'the fixture clock is frozen',
  };

  const at = (second: number): string => `2026-10-31T06:00:0${second}.000Z`;

  // High tier (data integrity: ownership of work, run in one transaction). Bug caught: any one
  // transfer left on the old session (a child still reporting to it, a question nobody can answer,
  // a watch or held card, the worktree), the successor not starting from the handoff, the old
  // session not retired and pointing at the successor, or a child stopped by the hand-off.
  test('the successor owns the child, its open question, the watch, the held card and the worktree', async () => {
    const w = await setUp();
    const gamma = await h.newHubProject(w.user, 'gamma ho-all');
    const asker = await h.newAgent(w.user, {
      name: 'Asker',
      tools: ['Read', 'mcp__hub__ask_agent'],
      projectIds: [gamma.id],
    });
    const lead = await h.newAgent(w.user, {
      name: 'Lead',
      tools: ['Read', 'mcp__hub__answer_agent', 'mcp__hub__ask_agent', ...HUB_TOOLS],
      projectIds: [gamma.id],
    });
    const leadSeat = await seat(w.user, lead);
    await line(w.user, w.managerSeat, leadSeat);
    await line(w.user, leadSeat, await seat(w.user, asker));
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE ho-m');
    const old = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: lead,
        projectId: gamma.id,
        text: 'GATE ho-old',
        worktree: { branch: 'feat/old' },
      }),
    );
    const oldRun = await until(() => runs.find((run) => run.sessionId === old));
    const child = dispatched(
      await toolsOf(oldRun)('dispatch_agent', {
        agentId: asker,
        projectId: gamma.id,
        text: 'GATE ho-child',
      }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));
    const asking = toolsOf(childRun)('ask_agent', { text: 'Which branch?' });
    const { questionsFor } = await import('../modules/sessions/questions');
    await until(() => (questionsFor(old).length > 0 ? true : undefined));
    const { sequelize } = await import('../database/models');
    const [[card]] = (await sequelize.query(
      `INSERT INTO "tasks" ("userId", "title", "status", "acceptedSessionId")
       VALUES (:user, 'held', 'inProgress', :old) RETURNING "id"`,
      { replacements: { user: w.user, old } },
    )) as unknown as [Array<{ id: number }>];
    await sequelize.query(
      `INSERT INTO "taskWatches" ("userId", "watcherSessionId", "targetKind", "targetId")
       VALUES (:user, :old, 'task', :card)`,
      { replacements: { user: w.user, old, card: card?.id } },
    );

    // a message the dispatcher sent mid-run
    dispatched(
      await toolsOf(manager)('dispatch_agent', { sessionId: old, text: 'GATE ho-mid-run' }),
    );
    // what the CLI stored of the old session: the brief, the owner asking what something means and
    // the reply (each with tool traffic and thinking around it), and the dispatcher's mid-run message
    const { sessionStore } = await import('../modules/claude/sessionStore');
    await sessionStore.append({ projectKey: 'unused', sessionId: old }, [
      {
        type: 'user',
        uuid: oldRun.openingId,
        timestamp: at(1),
        message: { role: 'user', content: 'GATE ho-old' },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: at(2),
        message: {
          role: 'assistant',
          content: [{ type: 'thinking', thinking: 'GATE ho-thinking', signature: 'x' }],
        },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: at(3),
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_ho', name: 'Read', input: { file_path: '/x' } }],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: at(4),
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_ho', content: 'GATE ho-tool-result' },
          ],
        },
      },
      {
        type: 'user',
        uuid: crypto.randomUUID(),
        timestamp: at(5),
        message: { role: 'user', content: 'what does that mean' },
      },
      {
        type: 'assistant',
        uuid: crypto.randomUUID(),
        timestamp: at(6),
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'It means the page ships.' }],
        },
      },
      {
        type: 'attachment',
        uuid: crypto.randomUUID(),
        timestamp: at(7),
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          prompt: oldRun.sent[1],
          source_uuid: oldRun.sentIds[1],
        },
      },
      // the child's question the hub wrapped as its own: not the owner's or the dispatcher's words
      {
        type: 'attachment',
        uuid: crypto.randomUUID(),
        timestamp: at(8),
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          prompt: oldRun.sent[0],
          source_uuid: oldRun.sentIds[0],
        },
      },
    ]);

    const { handOffSession } = await import('../modules/sessions/handOff');
    const view = await handOffSession(w.user, old, handoff);

    const { default: Session } = await import('../database/models/Session');
    const { handoffText, originalBriefText, PREDECESSOR_HANDOFF_HEADER } =
      await import('../modules/sessions/replacementHandoff');
    const [oldRow, successor, childRow] = await Promise.all([
      Session.findByPk(old),
      Session.findByPk(view.id),
      Session.findByPk(child),
    ]);
    expect([view.id === old, view.replacedBySessionId]).toEqual([false, null]);
    expect([
      successor?.agentId,
      successor?.projectId,
      successor?.mode,
      successor?.parentSessionId,
    ]).toEqual([lead, gamma.id, 'work', manager.sessionId]);
    expect([oldRow?.retired, oldRow?.replacedBySessionId]).toEqual([true, view.id]);
    expect(childRow?.parentSessionId).toBe(view.id);
    // a hand-off retires only the old session: its working child moved to the successor, not retired
    expect(childRow?.retired).toBe(false);
    const firstRun = await until(() => runs.find((run) => run.sessionId === view.id));
    // the worktree note, then the original brief exactly as dispatched, then the conversation word
    // for word (the owner's question and the reply, the dispatcher's mid-run message; the brief's
    // own message, the thinking, the call and its result left out), then the handoff
    const noteEnd = firstRun.prompt.indexOf(originalBriefText(`GATE ho-old${TEST_BRIEF_TEXT}`));
    expect(noteEnd).toBeGreaterThan(0);
    expect(firstRun.prompt.slice(0, noteEnd)).toContain(
      `You took over the worktree of session ${old}`,
    );
    const { CONVERSATION_HEADER } = await import('../modules/sessions/handOffConversation');
    expect(firstRun.prompt.slice(noteEnd)).toBe(
      [
        originalBriefText(`GATE ho-old${TEST_BRIEF_TEXT}`),
        `${CONVERSATION_HEADER}\nSession ${old}:\n\nOwner:\nwhat does that mean\n\nAgent:\nIt means the page ships.\n\nDispatcher:\nGATE ho-mid-run`,
        handoffText(handoff, PREDECESSOR_HANDOFF_HEADER),
      ].join('\n\n'),
    );
    for (const left of [
      'GATE ho-thinking',
      'GATE ho-tool-result',
      'toolu_ho',
      '/x',
      'Which branch?',
    ]) {
      expect(firstRun.prompt.slice(noteEnd)).not.toContain(left);
    }
    expect(firstRun.prompt).not.toContain('Handoff from the agent that dispatched you');
    expect(firstRun.prompt).toContain(`You took over the worktree of session ${old}`);
    const { liveWorktreeOf } = await import('../modules/worktrees/store');
    expect((await liveWorktreeOf(w.user, view.id))?.branch).toBe('feat/old');
    const owned = async (table: string, column: string): Promise<Array<string>> =>
      (
        await sequelize.query(
          `SELECT "${column}" AS "owner" FROM "${table}" WHERE "userId" = :user AND "${column}" IS NOT NULL`,
          {
            replacements: { user: w.user },
            type: 'SELECT',
          },
        )
      ).map((row) => (row as { owner: string }).owner);
    expect(await owned('taskWatches', 'watcherSessionId')).toEqual([view.id]);
    expect(await owned('tasks', 'acceptedSessionId')).toEqual([view.id]);

    // the question is the successor's to answer, and the child was never stopped
    const [question] = questionsFor(view.id);
    expect(questionsFor(old)).toEqual([]);
    expect(childRun.cancelled).toBe(false);
    const answered = await toolsOf(firstRun)('answer_agent', {
      questionId: question?.id ?? '',
      text: 'Use dev.',
    });
    expect(textOf(answered)).toBe('Answer delivered; the agent carries on with it.');
    expect(textOf(await asking)).toBe('Use dev.');

    // the child's closing reply goes to the successor
    release('ho-child');
    await until(() =>
      runs.find((run) => run.sessionId === view.id && run.prompt.includes(`Session ${child}`)),
    );
    expect(oldRun.sent.join('\n')).not.toContain('done: GATE ho-child');

    // the old id answers "handed off", to a wait and in its own last report to its dispatcher
    expect(textOf(await toolsOf(manager)('wait_for_agents', { sessionIds: [old] }))).toContain(
      `handed off to ${view.id}`,
    );
    release('ho-old');
    await until(() =>
      manager.sent.join('\n').includes(`handed off to ${view.id}`) ? true : undefined,
    );
    release('ho-m');
  });

  // High tier (state machine: who is owed a report). Bug caught (Card #568): a child running at the
  // hand-off whose closing report still went to the retired session. The trigger is the child's own
  // tools: a report from a session it dispatched wakes it through the attach its dispatcher's
  // dispatch gave it, which bound the child's report to that dispatcher again, so the hand-off's
  // move to the successor was undone. A second hand-off (a chain old -> first -> second) must end
  // at the live session, with neither earlier one hearing the report.
  test('a running child that is woken by its own child still reports to the live end of the hand-offs', async () => {
    const w = await setUp();
    const [lead, middle] = await Promise.all(
      ['Lead', 'Middle'].map(async (name) =>
        h.newAgent(w.user, { name, tools: ['Read', ...HUB_TOOLS], projectIds: [w.alpha] }),
      ),
    );
    const leadSeat = await seat(w.user, lead ?? 0);
    const middleSeat = await seat(w.user, middle ?? 0);
    await line(w.user, middleSeat, w.workerSeat);
    await line(w.user, leadSeat, middleSeat);
    await line(w.user, w.managerSeat, leadSeat);
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE ho2-m');
    const old = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: lead,
        projectId: w.alpha,
        text: 'GATE ho2-old',
      }),
    );
    const oldRun = await until(() => runs.find((run) => run.sessionId === old));
    const child = dispatched(
      await toolsOf(oldRun)('dispatch_agent', {
        agentId: middle,
        projectId: w.alpha,
        text: 'GATE ho2-child',
      }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));

    const { handOffSession } = await import('../modules/sessions/handOff');
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const saidIn = async (sessionId: string, opening: string, said: string): Promise<void> => {
      await sessionStore.append({ projectKey: 'unused', sessionId }, [
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          timestamp: at(1),
          message: { role: 'user', content: opening },
        },
        {
          type: 'user',
          uuid: crypto.randomUUID(),
          timestamp: at(2),
          message: { role: 'user', content: `owner says ${said}` },
        },
        {
          type: 'assistant',
          uuid: crypto.randomUUID(),
          timestamp: at(3),
          message: { role: 'assistant', content: [{ type: 'text', text: `agent says ${said}` }] },
        },
      ]);
    };
    await saidIn(old, 'GATE ho2-old', 'ho2-in-old');
    const first = await handOffSession(w.user, old, handoff);
    // what the first successor stored: the hand-off it was started with, then its own conversation
    const firstRun = await until(() => runs.find((run) => run.sessionId === first.id));
    await saidIn(first.id, firstRun.prompt, 'ho2-in-first');
    // the running child dispatches below itself, and that session's report wakes the child
    const leaf = dispatched(
      await toolsOf(childRun)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE ho2-leaf',
      }),
    );
    release('ho2-leaf');
    await until(() => (childRun.sent.join('\n').includes(`Session ${leaf}`) ? true : undefined));
    const second = await handOffSession(w.user, first.id, handoff);
    // a chain of hand-offs keeps the first brief
    const { originalBriefText } = await import('../modules/sessions/replacementHandoff');
    for (const successor of [first, second]) {
      const successorRun = await until(() => runs.find((run) => run.sessionId === successor.id));
      expect(successorRun.prompt).toContain(originalBriefText('GATE ho2-old'));
    }
    // the third session gets the brief and each session's conversation once, and only its own
    // predecessor's handoff: the first session's carried conversation is not carried again
    const secondRun = await until(() => runs.find((run) => run.sessionId === second.id));
    const occurrences = (text: string): number => secondRun.prompt.split(text).length - 1;
    const { PREDECESSOR_HANDOFF_HEADER } = await import('../modules/sessions/replacementHandoff');
    expect(
      [
        originalBriefText('GATE ho2-old'),
        'owner says ho2-in-old',
        'agent says ho2-in-old',
        'owner says ho2-in-first',
        'agent says ho2-in-first',
        PREDECESSOR_HANDOFF_HEADER,
      ].map(occurrences),
    ).toEqual([1, 1, 1, 1, 1, 1]);
    expect(secondRun.prompt.indexOf(`Session ${old}:`)).toBeLessThan(
      secondRun.prompt.indexOf(`Session ${first.id}:`),
    );

    release('ho2-child');
    const reported = (sessionId: string): boolean =>
      runs.some((run) => run.sessionId === sessionId && run.prompt.includes(`Session ${child}`));
    await until(() => (reported(second.id) ? true : undefined));
    expect([
      oldRun.sent.join('\n').includes(`Session ${child}`),
      reported(old),
      reported(first.id),
    ]).toEqual([false, false, false]);
    release('ho2-old');
    release('ho2-m');
  });

  // High tier (state machine: who is owed a report). Bug caught (Card #568 fix round): a dispatched
  // lead that dispatches its own child and ends its turn reports to its dispatcher at once, which
  // clears the dispatcher; the child's report then wakes the lead through the attach its dispatcher's
  // dispatch gave it, and that must bind the lead to its dispatcher again, or its next closing report
  // is dropped.
  test('a lead woken by its own child after it reported still reports to its dispatcher again', async () => {
    const w = await setUp();
    const lead = await h.newAgent(w.user, {
      name: 'AsyncLead',
      tools: ['Read', ...HUB_TOOLS],
      projectIds: [w.alpha],
    });
    const leadSeat = await seat(w.user, lead);
    await line(w.user, leadSeat, w.workerSeat);
    await line(w.user, w.managerSeat, leadSeat);
    const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE al-m');
    const child = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: lead,
        projectId: w.alpha,
        text: 'GATE al-child',
      }),
    );
    const childRun = await until(() => runs.find((run) => run.sessionId === child));
    const leaf = dispatched(
      await toolsOf(childRun)('dispatch_agent', {
        agentId: w.worker,
        projectId: w.alpha,
        text: 'GATE al-leaf',
      }),
    );
    const reportsOfChild = (): number =>
      manager.sent.filter((text) => text.includes(`Session ${child}`)).length;
    release('al-child');
    await until(() => (reportsOfChild() === 1 ? true : undefined));
    release('al-leaf');
    await until(() =>
      runs.find((run) => run.sessionId === child && run.prompt.includes(`Session ${leaf}`)),
    );
    await until(() => (reportsOfChild() === 2 ? true : undefined));
    release('al-m');
  });

  // Medium tier. Bug caught: a successor of an owner-started session (no dispatch_agent text to keep)
  // given an empty or invented brief instead of the one line saying none is recorded.
  test('the successor of a session with no recorded brief is told none is recorded', async () => {
    const w = await setUp();
    const run = await startOwn(w.user, w.manager, w.alpha, 'GATE ho-nobrief');
    const { handOffSession } = await import('../modules/sessions/handOff');
    const { NO_BRIEF_TEXT, BRIEF_HEADER } = await import('../modules/sessions/replacementHandoff');
    const view = await handOffSession(w.user, run.sessionId, handoff);
    const successorRun = await until(() =>
      runs.find((candidate) => candidate.sessionId === view.id),
    );
    expect(successorRun.prompt).toContain(NO_BRIEF_TEXT);
    expect(successorRun.prompt).not.toContain(BRIEF_HEADER);
    expect(successorRun.prompt).not.toContain('GATE ho-nobrief');
    release('ho-nobrief');
  });

  // High tier (authorization and state machine). Bug caught: a session handed off by someone else,
  // twice, retired, a consultant, or in a wait_for_agents, each with its reason named.
  test.each([
    ['one in a wait_for_agents', 'wait_for_agents'],
    ['a retired one', 'is retired'],
    ['a consult session', 'consult session cannot'],
    ['another user’s session', 'No such session'],
  ])('it refuses %s, naming the reason', async (name, reason) => {
    const w = await setUp();
    const run = await startOwn(w.user, w.manager, w.alpha, `ho-refuse ${name}`);
    const { default: Session } = await import('../database/models/Session');
    const { handOffSession } = await import('../modules/sessions/handOff');
    const { markWaiting } = await import('../modules/sessions/runState');
    let userId = w.user;
    if (name === 'a retired one')
      await Session.update({ retired: true }, { where: { id: run.sessionId } });
    if (name === 'a consult session')
      await Session.update({ mode: 'consult' }, { where: { id: run.sessionId } });
    if (name === 'one in a wait_for_agents') markWaiting(run.sessionId, 'agents');
    if (name === 'another user’s session') userId = await h.newUser();
    await expect(handOffSession(userId, run.sessionId, handoff)).rejects.toThrow(reason);
    expect((await Session.findByPk(run.sessionId))?.replacedBySessionId).toBeNull();
    expect(await Session.count({ where: { userId } })).toBe(userId === w.user ? 1 : 0);
  });

  // Medium tier. Bug caught: the hand-off-now request not reaching the session as a hub message.
  test('requestHandOff sends the session the hand-off-now message', async () => {
    const w = await setUp();
    const run = await startOwn(w.user, w.manager, w.alpha, 'GATE ho-req');
    const { requestHandOff } = await import('../modules/sessions/handOff');
    const { HAND_OFF_NOW_TEXT } = await import('../modules/sessions/hubMessage');
    await requestHandOff(w.user, run.sessionId);
    await until(() => (run.sent.includes(HAND_OFF_NOW_TEXT) ? true : undefined));
    release('ho-req');
  });

  // High tier (data integrity, state machine). Bug caught: hand_off not served to an agent whose
  // tool list and seat name no hub tool, the successor's id not answered, the successor not started
  // from the handoff, the old session left running or brought back (a message to the retired id
  // restarts it), or the call's own run not stopped.
  test('hand_off hands the caller over, answers the successor and ends the caller’s step', async () => {
    const w = await setUp();
    const bare = await extraAgent(w, 'Bare', ['Read']);
    const run = await startOwn(w.user, bare, w.alpha, 'GATE ho-tool');
    const result = await toolsOf(run)('hand_off', handoff);
    const [, successorId] = /^Handed off to session (\S+)\./.exec(textOf(result)) ?? [];
    expect(result.isError).toBeUndefined();
    expect(successorId).toBeString();
    const { handoffText, PREDECESSOR_HANDOFF_HEADER } =
      await import('../modules/sessions/replacementHandoff');
    const firstRun = await until(() =>
      runs.find((candidate) => candidate.sessionId === successorId),
    );
    expect(firstRun.prompt).toContain(handoffText(handoff, PREDECESSOR_HANDOFF_HEADER));
    expect(firstRun.prompt).toContain('Handoff from the session you replace (your own predecessor');
    expect(firstRun.prompt).not.toContain('Handoff from the agent that dispatched you');
    // the step ends on its own, after the answer; the stub's cancel is the turn's
    await until(() => (run.cancelled ? true : undefined));
    const { default: Session } = await import('../database/models/Session');
    const [oldRow, successor] = await Promise.all([
      Session.findByPk(run.sessionId),
      Session.findByPk(successorId),
    ]);
    expect([oldRow?.retired, oldRow?.replacedBySessionId]).toEqual([true, successorId ?? null]);
    expect([successor?.agentId, successor?.projectId]).toEqual([bare, w.alpha]);
    // the old session was not restarted by the step's end
    expect(runs.filter((candidate) => candidate.sessionId === run.sessionId)).toHaveLength(1);
    release('ho-tool');
  });

  // High tier (untrusted input). Bug caught: a missing, empty, blank, over-long or unknown field
  // handed off with a half-made successor, or refused without naming the field.
  test.each([
    ['a missing traps', { state: 'a', remaining: 'b' }, 'traps: missing (required)'],
    ['an empty remaining', { state: 'a', remaining: '', traps: 'c' }, 'remaining: '],
    ['a blank state', { state: '   ', remaining: 'b', traps: 'c' }, 'state: '],
    ['an over-long traps', { state: 'a', remaining: 'b', traps: 'x'.repeat(100_000) }, 'traps: '],
  ])('hand_off refuses %s naming the field and hands nothing off', async (name, input, field) => {
    const w = await setUp();
    const run = await startOwn(w.user, w.manager, w.alpha, `GATE ho-bad ${name}`);
    const result = await toolsOf(run)('hand_off', input);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toStartWith(`Hand-off refused: ${field}`);
    expect(textOf(result)).not.toContain('received undefined');
    const { default: Session } = await import('../database/models/Session');
    expect(await Session.count({ where: { userId: w.user } })).toBe(1);
    expect(run.cancelled).toBe(false);
    release(`ho-bad`);
  });

  // High tier (state machine). Bug caught: a conflict of the hand-off thrown past the tool instead
  // of read by the agent, or the step ended for a refusal that handed nothing off.
  test('hand_off reads a refusal of the hand-off as a tool error and keeps the step running', async () => {
    const w = await setUp();
    const run = await startOwn(w.user, w.manager, w.alpha, 'GATE ho-wait');
    const { markWaiting } = await import('../modules/sessions/runState');
    markWaiting(run.sessionId, 'agents');
    const result = await toolsOf(run)('hand_off', handoff);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toStartWith('Hand-off refused: ');
    expect(textOf(result)).toContain('wait_for_agents');
    await Bun.sleep(10);
    expect(run.cancelled).toBe(false);
    release('ho-wait');
  });

  // Medium tier. Bug caught: the context nudge still asking for a checklist reply, not naming the
  // hand_off tool or the three fields it takes.
  test('the context nudge tells the agent to call hand_off, not to reply with a checklist', async () => {
    const { CONTEXT_NUDGE_TEXT } = await import('../modules/sessions/hubMessage');
    expect(CONTEXT_NUDGE_TEXT).toContain(
      'call the hand_off tool instead of replying with a checklist',
    );
    for (const field of ['state:', 'remaining:', 'traps:'])
      expect(CONTEXT_NUDGE_TEXT).toContain(field);
    expect(CONTEXT_NUDGE_TEXT).not.toContain('Not done:');
  });

  // Medium tier. Bug caught: agents handing off the moment a nudge arrived, with detached jobs
  // still running; every process ends with its run, so the jobs were lost and rerun from zero.
  // Medium tier. Bug caught (audit of 87 hand-offs): successors lacking the brief and the owner's
  // words, given 8-char ids artifact_read refuses, and unaware of approvals waiting on the owner.
  test('the nudge and the handoff text ask for full ids, what waits on others, and say the brief and conversation are carried', async () => {
    const { CONTEXT_NUDGE_TEXT, HAND_OFF_NOW_TEXT } =
      await import('../modules/sessions/hubMessage');
    const { HAND_OFF_DESCRIPTION } = await import('../modules/claude/tools/handOff');
    const { agentsBlock } = await import('../modules/claude/toolGroups/agentsBlock');
    // the fields' contents are said once, in the agents block both hand_off and a replacing
    // dispatch_agent are keyed to
    const handoffText = agentsBlock.sections
      .filter(({ tools }) => tools.includes('hand_off') && tools.includes('dispatch_agent'))
      .map(({ text }) => text)
      .join('\n');
    for (const text of [CONTEXT_NUDGE_TEXT, handoffText]) {
      expect(text).toContain('never a shortened prefix');
      expect(text).toContain('waiting on someone else');
      expect(text).toContain('what proves it done');
      expect(text).toContain('word for word');
    }
    for (const text of [CONTEXT_NUDGE_TEXT, HAND_OFF_NOW_TEXT]) {
      expect(text).toContain('gets your original brief');
      expect(text).not.toContain('never sees the brief');
    }
    // the successor gets the first brief and the conversation
    expect(HAND_OFF_DESCRIPTION).toContain(
      'the brief your dispatcher gave you when it started you',
    );
    expect(handoffText).toContain(
      "the replaced session's conversation (and that of the sessions before it in its chain), word for word",
    );
    expect(HAND_OFF_DESCRIPTION).not.toContain('not your conversation');
  });

  test('the nudge and hand_off say to hand off only at a safe point and to keep job results', async () => {
    const { CONTEXT_NUDGE_TEXT, HAND_OFF_NOW_TEXT } =
      await import('../modules/sessions/hubMessage');
    const { HAND_OFF_DESCRIPTION } = await import('../modules/claude/tools/handOff');
    expect(CONTEXT_NUDGE_TEXT).toContain('do not hand off in the middle of work');
    expect(CONTEXT_NUDGE_TEXT).toContain('safe point');
    expect(CONTEXT_NUDGE_TEXT).toContain('Every process you started ends with this run');
    expect(CONTEXT_NUDGE_TEXT).toContain('each job you ran with its result');
    expect(HAND_OFF_DESCRIPTION).toContain('only at a safe point');
    expect(HAND_OFF_DESCRIPTION).toContain('It does not move: the processes you started');
    expect(HAND_OFF_NOW_TEXT).toContain('name it in remaining');
  });
});

describe('forwarding an image to the dispatcher or the owner', () => {
  // The chain under test: Manager (started by the owner) dispatches Lead, which dispatches Asker.
  // `tag` makes the gate names of each test its own: a run is found by its text.
  const chain = async (w: World, tag: string) => {
    const lead = await extraAgent(w, 'Lead', ['Read', ...HUB_TOOLS]);
    const asker = await extraAgent(w, 'Asker', ['Read']);
    const leadSeat = await seat(w.user, lead);
    await line(w.user, w.managerSeat, leadSeat);
    await line(w.user, leadSeat, await seat(w.user, asker));
    const manager = await startOwn(w.user, w.manager, w.alpha, `GATE ${tag}-m`);
    const leadId = dispatched(
      await toolsOf(manager)('dispatch_agent', {
        agentId: lead,
        projectId: w.alpha,
        text: `GATE ${tag}-l`,
      }),
    );
    const leadRun = await until(() => runs.find((run) => run.sessionId === leadId));
    const askerId = dispatched(
      await toolsOf(leadRun)('dispatch_agent', {
        agentId: asker,
        projectId: w.alpha,
        text: `GATE ${tag}-a`,
      }),
    );
    const askerRun = await until(() => runs.find((run) => run.sessionId === askerId));
    return { manager, leadRun, askerRun };
  };

  // An image the session shared, stored as share_image stores it.
  const imageIn = async (user: number, sessionId: string): Promise<string> => {
    const { storeAgentImage } = await import('../modules/images/store');
    const image = await storeAgentImage({
      sessionId,
      userId: user,
      name: 'shot.png',
      path: 'shot.png',
      mime: 'image/png',
      width: 1,
      height: 1,
      data: Buffer.from('forwarded-bytes'),
    });
    return image.id;
  };

  const copiesIn = async (sessionId: string) => {
    const { sequelize } = await import('../database/models');
    const { QueryTypes } = await import('sequelize');
    return sequelize.query<{
      id: string;
      source: string;
      messageId: string | null;
      forwardedFromImageId: string;
      forwardedBySessionId: string;
      forwardedByAgentName: string;
    }>(`SELECT * FROM "sessionImages" WHERE "sessionId" = $1 AND "source" = 'forward'`, {
      bind: [sessionId],
      type: QueryTypes.SELECT,
    });
  };

  // High tier (authorization: which session's images leave it, and where they may go). Bug caught:
  // an image of another session (or one that does not exist) forwarded, or told apart from the
  // other by its refusal (an existence leak); a session nobody dispatched, or the owner's own chat,
  // given a target; a refusal that still left a copy in some session.
  test('refuses an image not in the caller’s session without telling it from a missing one, and a target that does not exist', async () => {
    const w = await setUp();
    const { manager, leadRun, askerRun } = await chain(w, 'fwr');
    const managerImage = await imageIn(w.user, manager.sessionId);
    const leadImage = await imageIn(w.user, leadRun.sessionId);
    const forward = async (run: Run, imageId: string, to: string): Promise<string> =>
      textOf(await toolsOf(run)('forward_image', { imageId, to }));
    const notInSession = (text: string): void => {
      expect(text).toStartWith('Forward refused: That image is not in your session.');
    };
    const [fromParent, fromGrandparent, missing, notAnId] = [
      await forward(askerRun, leadImage, 'dispatcher'),
      await forward(askerRun, managerImage, 'owner'),
      await forward(askerRun, crypto.randomUUID(), 'dispatcher'),
      await forward(askerRun, 'not-an-id', 'dispatcher'),
    ];
    for (const text of [fromParent, fromGrandparent, missing, notAnId]) notInSession(text);
    expect(new Set([fromParent, fromGrandparent, missing, notAnId]).size).toBe(1);

    // no dispatcher: the owner started the manager's session, which is the owner's chat
    const noDispatcher = await forward(manager, managerImage, 'dispatcher');
    expect(noDispatcher).toContain('No agent dispatched you');
    expect(noDispatcher).toContain('sees its images in this chat');
    const ownerChat = await forward(manager, managerImage, 'owner');
    expect(ownerChat).toContain("You are the owner's chat");
    expect(ownerChat).toContain('sees its images here');
    for (const sessionId of [manager.sessionId, leadRun.sessionId, askerRun.sessionId]) {
      expect(await copiesIn(sessionId)).toEqual([]);
    }
    release('fwr-a');
    release('fwr-l');
    release('fwr-m');
  });

  // High tier (authorization). Bug caught: the owner's own upload in the caller's session (source
  // user, still in the composer or already taken by a message) forwarded, which the card forbids: a
  // caller passes on only what it shared or was sent. Its refusal must be the one of a missing id.
  test('refuses an image the owner uploaded to the caller’s session, taken by a message or not', async () => {
    const w = await setUp();
    const { leadRun, askerRun } = await chain(w, 'fwu');
    const { sequelize } = await import('../database/models');
    const uploadIn = async (sessionId: string, messageId: string | null): Promise<string> => {
      const id = crypto.randomUUID();
      await sequelize.query(
        `INSERT INTO "sessionImages"
           ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "data",
            "messageId", "position")
         VALUES ($1, $2, $3, 'user', 'upload.png', 'image/png', 15, 1, 1, $4, $5, $6)`,
        {
          bind: [
            id,
            sessionId,
            w.user,
            Buffer.from('forwarded-bytes'),
            messageId,
            messageId === null ? null : 0,
          ],
        },
      );
      return id;
    };
    const waiting = await uploadIn(askerRun.sessionId, null);
    const taken = await uploadIn(askerRun.sessionId, crypto.randomUUID());
    const refusals = new Set<string>();
    for (const imageId of [waiting, taken, crypto.randomUUID()]) {
      for (const to of ['dispatcher', 'owner']) {
        const answer = await toolsOf(askerRun)('forward_image', { imageId, to });
        expect(answer.isError).toBe(true);
        expect(textOf(answer)).toStartWith('Forward refused: That image is not in your session.');
        refusals.add(textOf(answer));
      }
    }
    expect(refusals.size).toBe(1);
    for (const sessionId of [leadRun.sessionId, askerRun.sessionId]) {
      expect(await copiesIn(sessionId)).toEqual([]);
    }
    release('fwu-a');
    release('fwu-l');
    release('fwu-m');
  });

  // High tier (authorization, and who sees what). Bug caught: "owner" delivered to the dispatcher
  // instead of the top of the chain (or the reverse); the sender's name and session lost from the
  // copy; the copy never taken by a message (the target's chat then never shows it); the original
  // moved instead of copied; the target's message not naming the sender.
  test('"dispatcher" delivers to the session that dispatched the caller and "owner" to the top of its chain', async () => {
    const w = await setUp();
    const { manager, leadRun, askerRun } = await chain(w, 'fwd');
    const original = await imageIn(w.user, askerRun.sessionId);

    const toLead = await toolsOf(askerRun)('forward_image', {
      imageId: original,
      to: 'dispatcher',
    });
    expect(toLead.isError).toBeUndefined();
    const [leadCopy] = await copiesIn(leadRun.sessionId);
    expect(leadCopy).toMatchObject({
      forwardedFromImageId: original,
      forwardedBySessionId: askerRun.sessionId,
      forwardedByAgentName: 'Asker',
    });
    expect(leadCopy?.messageId).not.toBeNull();
    expect(textOf(toLead)).toContain(`session ${leadRun.sessionId} (Lead)`);
    expect(textOf(toLead)).toContain(`image ${leadCopy?.id} there`);
    const [leadMessage] = await until(() => (leadRun.sent.length > 0 ? leadRun.sent : undefined));
    expect(leadMessage).toContain(`The agent Asker (session ${askerRun.sessionId}) forwarded you`);
    expect(leadMessage).toContain(`image ${leadCopy?.id}`);
    expect(await copiesIn(manager.sessionId)).toEqual([]);

    // the receiver passes the copy on, by the id its message named: to the owner's chat, which is
    // the top of the chain, past the asker's own dispatcher
    const toOwner = await toolsOf(askerRun)('forward_image', { imageId: original, to: 'owner' });
    expect(textOf(toOwner)).toContain(`session ${manager.sessionId} (Manager)`);
    expect(await copiesIn(manager.sessionId)).toHaveLength(1);
    const passedOn = await toolsOf(leadRun)('forward_image', {
      imageId: leadCopy?.id ?? '',
      to: 'owner',
    });
    expect(passedOn.isError).toBeUndefined();
    const atManager = await copiesIn(manager.sessionId);
    expect(atManager.map((copy) => copy.forwardedBySessionId).toSorted()).toEqual(
      [askerRun.sessionId, leadRun.sessionId].toSorted(),
    );
    // the original stays where it was
    expect(await copiesIn(askerRun.sessionId)).toEqual([]);
    release('fwd-a');
    release('fwd-l');
    release('fwd-m');
  });

  // Medium tier (the wait flow). Bug caught: a forward ending the dispatcher's wait_for_agents early
  // (its answer then read as a report), or the wait's answer carrying the image message, or the
  // message lost until the wait ends: a dispatcher in a wait gets the message into its running run
  // at once, the wait goes on, and the wait's answer is the child's report alone.
  test('a dispatcher inside wait_for_agents has the forward in its running run, and the wait goes on', async () => {
    const w = await setUp();
    const { leadRun, askerRun } = await chain(w, 'fww');
    const original = await imageIn(w.user, askerRun.sessionId);
    const stateOf = async (sessionId: string): Promise<string> =>
      (await h.api(w.user, 'GET', `/api/v1/sessions/${sessionId}`)).json.state as string;
    const waiting = toolsOf(leadRun)('wait_for_agents', { sessionIds: [askerRun.sessionId] });
    let answered = false;
    void waiting.then(() => {
      answered = true;
    });
    while ((await stateOf(leadRun.sessionId)) !== 'waiting') await Bun.sleep(2);

    await toolsOf(askerRun)('forward_image', { imageId: original, to: 'dispatcher' });
    const [message] = await until(() => (leadRun.sent.length > 0 ? leadRun.sent : undefined));
    expect(message).toContain('forwarded you an image');
    // a round trip through the hub after the message, then the wait still has not answered
    await h.api(w.user, 'GET', '/api/v1/health');
    expect(answered).toBe(false);
    expect(await stateOf(leadRun.sessionId)).toBe('waiting');

    release('fww-a');
    const answer = textOf(await waiting);
    expect(answer).toContain(`Session ${askerRun.sessionId}: finished.`);
    expect(answer).not.toContain('forwarded you an image');
    expect(leadRun.sent).toHaveLength(1);
    expect(runs.filter((run) => run.sessionId === leadRun.sessionId)).toHaveLength(1);
    release('fww-l');
    release('fww-m');
  });
});

describe('continuing a session past the context limit', () => {
  // High tier (authorization of a send, set by the hub setting and the org chart). Bug caught, one
  // row each: a worker's nudged session continued with the setting on (the refusal missing, or
  // without the last checklist or the fresh-agent text); a lead's session refused, because the
  // refusal read a role tag or the seat's own leader instead of the seat's own delegate lines; a
  // session refused with the setting off.
  const FRESH_AGENT_TEXT = 'dispatch a fresh agent: carry forward state, not done and traps';

  // The manager with a worker and a lead (a seat with a delegate line of its own) it dispatched, both
  // finished and both nudged at `nudgedLevel` (default list: 500k is the limit, 300k a reminder).
  const nudgedWorkerAndLead = async (name: string, nudgedLevel = 500_000) => {
    const w = await setUp();
    const lead = await extraAgent(w, 'Lead', ['Read']);
    const tester = await extraAgent(w, 'Tester', ['Read']);
    const leadSeat = await seat(w.user, lead);
    // the lower line first: a seat with a leader cannot take on a seat with none (the level rule)
    await line(w.user, leadSeat, await seat(w.user, tester));
    await line(w.user, w.managerSeat, leadSeat);
    const call = toolsOf(await startOwn(w.user, w.manager, w.alpha, `GATE ${name}-m`));
    const dispatchAndFinish = async (agentId: number, text: string): Promise<string> => {
      const sessionId = dispatched(
        await call('dispatch_agent', { agentId, projectId: w.alpha, text }),
      );
      // already idle when the wait starts, or finished while it waits
      expect(textOf(await call('wait_for_agents', { sessionIds: [sessionId] }))).toMatch(
        /finished|idle/,
      );
      await Session.update(
        { contextNudgedAt: new Date(), contextNudgedLevel: nudgedLevel },
        { where: { id: sessionId } },
      );
      return sessionId;
    };
    const workerSession = await dispatchAndFinish(w.worker, `${name} worker job`);
    const leadSession = await dispatchAndFinish(lead, `${name} lead job`);
    return { call, workerSession, leadSession, release: () => release(`${name}-m`) };
  };

  test('with the setting on, a worker past the limit is refused with its last checklist and the fresh-agent text', async () => {
    await updateHubSettings({ refuseContextLimitWorkers: true });
    const { call, workerSession, release: releaseManager } = await nudgedWorkerAndLead('ctxw');
    const refused = await call('dispatch_agent', { sessionId: workerSession, text: 'more' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`session ${workerSession} is over the context limit`);
    expect(textOf(refused)).toContain('Its last checklist:\ndone: ctxw worker job');
    expect(textOf(refused)).toContain(FRESH_AGENT_TEXT);
    // refused before anything was sent: no second run of the worker
    expect(runs.filter((run) => run.sessionId === workerSession)).toHaveLength(1);
    releaseManager();
  });

  test('High: a worker with room left is cut off at the first reminder, or one past the highest size continues: with the setting on, one nudged at the first size continues and one nudged at the highest listed size is refused', async () => {
    await updateHubSettings({ refuseContextLimitWorkers: true });
    const first = await nudgedWorkerAndLead('ctxf', 300_000);
    const allowed = await first.call('dispatch_agent', {
      sessionId: first.workerSession,
      text: 'ctxf again',
    });
    expect(allowed.isError).toBeFalsy();
    await until(() =>
      runs.find((run) => run.sessionId === first.workerSession && run.prompt === 'ctxf again'),
    );
    first.release();
    await updateHubSettings({ contextNudgeLevels: [300_000, 400_000] });
    const second = await nudgedWorkerAndLead('ctxh', 400_000);
    const refused = await second.call('dispatch_agent', {
      sessionId: second.workerSession,
      text: 'more',
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(`session ${second.workerSession} is over the context limit`);
    second.release();
  });

  test('with no sizes listed there is no limit, and a worker continues', async () => {
    await updateHubSettings({ refuseContextLimitWorkers: true, contextNudgeLevels: [] });
    const { call, workerSession, release: releaseManager } = await nudgedWorkerAndLead('ctxe');
    const sent = await call('dispatch_agent', { sessionId: workerSession, text: 'ctxe again' });
    expect(sent.isError).toBeFalsy();
    await until(() =>
      runs.find((run) => run.sessionId === workerSession && run.prompt === 'ctxe again'),
    );
    releaseManager();
  });

  test("with the setting on, a lead's session past the limit continues", async () => {
    await updateHubSettings({ refuseContextLimitWorkers: true });
    const { call, leadSession, release: releaseManager } = await nudgedWorkerAndLead('ctxl');
    const sent = await call('dispatch_agent', { sessionId: leadSession, text: 'ctxl again' });
    expect(sent.isError).toBeFalsy();
    await until(() =>
      runs.find((run) => run.sessionId === leadSession && run.prompt === 'ctxl again'),
    );
    releaseManager();
  });

  test('with the setting off, both a worker and a lead past the limit continue', async () => {
    const {
      call,
      workerSession,
      leadSession,
      release: releaseManager,
    } = await nudgedWorkerAndLead('ctxo');
    for (const [sessionId, text] of [
      [workerSession, 'ctxo worker again'],
      [leadSession, 'ctxo lead again'],
    ] as const) {
      const sent = await call('dispatch_agent', { sessionId, text });
      expect([text, sent.isError]).toEqual([text, undefined]);
      await until(() => runs.find((run) => run.sessionId === sessionId && run.prompt === text));
    }
    releaseManager();
  });
});
