import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { HUB_TOOLS_REQUEST_TOKENS } from '../modules/claude/context/contextConstants';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { DISPATCH_AGENT_DESCRIPTION } from '../modules/claude/tools/dispatchAgent';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The hub tools (modules/claude/tools/) as an agent uses them: the real app, database, dispatch,
 * turns and reports, with the agent runner replaced by a stub (harness.ts), so no real agent runs.
 * A tool is called the way the CLI calls it, through the handler the run was given, bound to the
 * session that run belongs to. Run with the compose stack up: see the harness header.
 *
 * Who may address which session, and the width limit, are High tier (authorization, and a limit on
 * what one user can spend at once); each is one table of its edges. The rest is one Medium-tier
 * flow per way the hub hands a result back differently: taken by a wait, sent mid-run when the wait
 * ran out, sent as a new run when the dispatcher is idle, taken by a stop. Four tests for the
 * dispatch flow, one over the three a Medium-tier unit gets: the hand-back paths each lose or double
 * a result in their own way. The context breakdown is a separate contract (what the owner is shown).
 */

interface Run {
  sessionId: string;
  prompt: string;
  options: RunOptions;
  // what was sent into the running turn
  sent: Array<string>;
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
  typeof prompt === 'string' ? prompt : (prompt.at(-1) ?? '');

const TOKENS = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  const text = newestText(prompt);
  const run: Run = {
    sessionId: session.id,
    prompt: text,
    options,
    sent: [],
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
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: reply }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled,
      terminalReason: cancelled ? 'aborted_tools' : null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: TOKENS,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
    };
  })();
  return {
    send: (message) => {
      if (run.finished) return null;
      run.sent.push(message);
      return crypto.randomUUID();
    },
    cancel: () => {
      run.cancelled = true;
      ended.resolve(true);
    },
    done,
  };
};

const measuredHubTools: Array<Array<string>> = [];

let h: Harness;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureHubToolTokens: async (tools) => {
      measuredHubTools.push(tools.map((tool) => tool.description));
      return Promise.resolve(777);
    },
  });
}, 120_000);

afterAll(async () => {
  for (const open of gates.values()) open();
  await h.stop();
}, 60_000);

afterEach(() => {
  delete Bun.env['HUB_MAX_RUNNING_SESSIONS'];
  delete Bun.env['HUB_TOOL_TIMEOUT_SECONDS'];
});

const LIVENESS = 30_000;

const HUB_TOOLS = [
  'mcp__hub__agent_status',
  'mcp__hub__dispatch_agent',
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

interface World {
  user: number;
  alpha: number;
  beta: number;
  worker: number;
  manager: number;
}

// A user with an account, two projects, a worker on both and a manager with the hub tools on alpha.
const setUp = async (): Promise<World> => {
  const user = await h.newUser();
  await h.newAccount(user);
  const project = async (name: string): Promise<number> =>
    (await h.api(user, 'POST', '/api/v1/projects', { name })).json.id as number;
  const alpha = await project('alpha');
  const beta = await project('beta');
  const agent = async (name: string, tools: Array<string>, projects: Array<number>) => {
    const created = await h.api(user, 'POST', '/api/v1/agents', agentBody(name, tools, projects));
    expect(created.status).toBe(201);
    return created.json.id as number;
  };
  const worker = await agent('Worker', ['Read'], [alpha, beta]);
  const manager = await agent('Manager', ['Read', ...HUB_TOOLS], [alpha]);
  return { user, alpha, beta, worker, manager };
};

// Starts a session of the agent over the socket with this text and returns its first run.
const startOwn = async (
  user: number,
  agentId: number,
  projectId: number,
  text: string,
): Promise<Run> => {
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId, projectId, text });
  const run = await until(() => runs.find((candidate) => candidate.prompt === text));
  await socket.close();
  return run;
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
    return (await definition.handler(input, { signal })) as ToolText;
  };

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const dispatched = (result: ToolText): string => {
  const match = /^sessionId: (\S+)$/.exec(textOf(result));
  if (match?.[1] === undefined) throw new Error(`not dispatched: ${textOf(result)}`);
  return match[1];
};

describe('who a dispatcher may address', () => {
  // High tier (authorization). Bug caught: a dispatcher reaching a session outside its subtree,
  // another user's session or agent, or its own or an ancestor's session (which deadlocks), through
  // any of the four tools; or a refusal that tells a foreign session apart from a missing one.
  test(
    'reaches its own subtree only, and refuses itself and its ancestors with the reason',
    async () => {
      const w = await setUp();
      const other = await setUp();
      const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE auth-m manage');
      const sibling = await startOwn(w.user, w.worker, w.alpha, 'GATE auth-s alone');
      const foreign = await startOwn(other.user, other.worker, other.alpha, 'GATE auth-f theirs');
      const call = toolsOf(manager);

      // a lead under the manager, itself a manager, so it holds the tools too
      const lead = dispatched(
        await call('dispatch_agent', {
          agentId: w.manager,
          projectId: w.alpha,
          text: 'GATE auth-l lead',
        }),
      );
      const leadRun = await until(() => runs.find((run) => run.sessionId === lead));
      const leadCall = toolsOf(leadRun);
      const worker = dispatched(
        await leadCall('dispatch_agent', {
          agentId: w.worker,
          projectId: w.beta,
          text: 'GATE auth-w work',
        }),
      );
      // the grandchild is in the manager's subtree
      expect(textOf(await call('agent_status', { sessionIds: [worker] }))).toContain('running');

      const missing = crypto.randomUUID();
      for (const target of [sibling.sessionId, foreign.sessionId, missing, 'not-a-uuid']) {
        const sends = await call('dispatch_agent', { sessionId: target, text: 'hi' });
        expect([sends.isError, textOf(sends)]).toEqual([true, 'Dispatch refused: No such session']);
        for (const [tool, input] of [
          ['wait_for_agents', { sessionIds: [target] }],
          ['agent_status', { sessionIds: [target] }],
          ['stop_agent', { sessionId: target }],
        ] as const) {
          const answer = await call(tool, input);
          expect(answer.isError).toBe(true);
          expect(textOf(answer)).toEndWith(': No such session');
        }
      }
      const foreignAgent = await call('dispatch_agent', {
        agentId: other.worker,
        projectId: other.alpha,
        text: 'hi',
      });
      expect(foreignAgent.isError).toBe(true);
      const foreignProject = await call('dispatch_agent', {
        agentId: w.worker,
        projectId: other.alpha,
        text: 'hi',
      });
      expect(foreignProject.isError).toBe(true);

      for (const target of [lead, manager.sessionId]) {
        for (const answer of [
          await leadCall('dispatch_agent', { sessionId: target, text: 'hi' }),
          await leadCall('wait_for_agents', { sessionIds: [target] }),
        ]) {
          expect(answer.isError).toBe(true);
          expect(textOf(answer)).toContain('waiting on you');
        }
      }
      // nothing refused reached a run
      expect(foreign.sent).toEqual([]);
      expect(sibling.sent).toEqual([]);
      expect(manager.sent).toEqual([]);
      expect(runs.filter((run) => run.prompt === 'hi')).toEqual([]);
      for (const gate of ['auth-w', 'auth-l', 'auth-f', 'auth-s', 'auth-m']) release(gate);
    },
    LIVENESS,
  );
});

describe('how many sessions one user may run at once', () => {
  // High tier (a limit on one user's spend). Bug caught: the limit ignored, counted across all
  // users instead of per user, fixed in code rather than read from the setting, or counting a
  // message into a session that is already running as a new run.
  test(
    'refuses a dispatch at the limit set in the environment, per user',
    async () => {
      const w = await setUp();
      const other = await setUp();
      await startOwn(other.user, other.worker, other.alpha, 'GATE cap-o busy elsewhere');
      Bun.env['HUB_MAX_RUNNING_SESSIONS'] = '2';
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

      Bun.env['HUB_MAX_RUNNING_SESSIONS'] = '3';
      dispatched(
        await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE cap-2' }),
      );
      for (const gate of ['cap-1', 'cap-2', 'cap-m', 'cap-o']) release(gate);
    },
    LIVENESS,
  );
});

describe('getting the results back', () => {
  // Medium tier (the dispatch flow). Bug caught: dispatch blocking until the child finishes, two
  // children in two projects not running side by side or not both reported, a report missing the
  // closing reply or the hub's figures, or a result a wait took also sent as a hub message, or
  // given to a second wait; or the dispatcher's session view not saying it is waiting while its
  // wait blocks, or still saying so after the wait has answered.
  test(
    'dispatch answers at once, and one wait takes both projects’ results, once',
    async () => {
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
      const reports = await import('../modules/sessions/reports');
      const registered = spyOn(reports, 'awaitReport');
      const waiting = call('wait_for_agents', { sessionIds: [one, two] });
      await until(() => (registered.mock.calls.length === 2 ? true : undefined));
      registered.mockRestore();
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
    },
    LIVENESS,
  );

  // Medium tier. Bug caught: a wait that ran out of time stopping the child, answering with the
  // CLI's timeout instead of "still running", or the child's later result lost, or sent twice,
  // instead of reaching the busy dispatcher once as a hub message.
  test(
    'a wait that runs out leaves the child working, and its result reaches the busy dispatcher once',
    async () => {
      Bun.env['HUB_TOOL_TIMEOUT_SECONDS'] = '5';
      const w = await setUp();
      const manager = await startOwn(w.user, w.manager, w.alpha, 'GATE late-m manage');
      const call = toolsOf(manager);
      const child = dispatched(
        await call('dispatch_agent', { agentId: w.worker, projectId: w.beta, text: 'GATE late-c' }),
      );
      const answer = textOf(await call('wait_for_agents', { sessionIds: [child] }));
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
    },
    LIVENESS,
  );

  // Medium tier. Bug caught: an idle dispatcher never told (no run started for the result), told
  // twice, or a stopped child's result sent as a hub message on top of the stop's own answer, or a
  // stop that leaves the child running.
  test(
    'an idle dispatcher is woken by a run of its own, and a stop takes its own result',
    async () => {
      const w = await setUp();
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
      const stopped = textOf(await call('stop_agent', { sessionId: child }));
      expect(stopped).toContain(`Session ${child}: stopped before it finished.`);
      expect(runs.find((run) => run.prompt === 'GATE idle-d again')?.cancelled).toBe(true);
      expect(textOf(await call('stop_agent', { sessionId: child }))).toBe(
        `Session ${child}: not running, nothing to stop.`,
      );
      // one wake-up run in all: the stopped child's result went to stop_agent only
      expect(runs.filter((run) => run.sessionId === manager.sessionId)).toHaveLength(2);
    },
    LIVENESS,
  );
});

describe("the hub tools in an agent's context breakdown", () => {
  // Low tier, named by the brief: the owner reads the breakdown to see what fills an agent's
  // context outside his control. Bug caught: the hub tools' descriptions and schemas missing from
  // it (or shown for an agent without them), measured from another tool set than the one a run
  // serves, or the per-use hub texts (the interrupt note, the wake-up, the two nudges while they
  // are on) not listed or not counted.
  test(
    'lists the hub tools as served, and the hub texts each use adds',
    async () => {
      const w = await setUp();
      const manager = await h.api(w.user, 'GET', `/api/v1/agents/${w.manager}`);
      const { items, perUse } = manager.json.contextBreakdown as {
        items: Array<{ kind: string; tokens: number | null }>;
        perUse: Array<{ kind: string; tokens: number | null }>;
      };
      expect(items.find((item) => item.kind === 'hubTools')?.tokens).toBe(
        777 + HUB_TOOLS_REQUEST_TOKENS,
      );
      expect(measuredHubTools.at(-1)).toHaveLength(4);
      expect(measuredHubTools.at(-1)).toContain(DISPATCH_AGENT_DESCRIPTION);
      expect(perUse.map((item) => item.kind)).toEqual([
        'interruptNote',
        'wakeUp',
        'runNudge',
        'contextNudge',
      ]);
      expect(perUse.every((item) => typeof item.tokens === 'number')).toBe(true);
      // the stub meter counts characters: each nudge is its own measured text plus the CLI's framing
      const { CONTEXT_NUDGE_MESSAGE, RUN_NUDGE_MESSAGE } =
        await import('../modules/sessions/hubMessage');
      const { MID_RUN_MESSAGE_TOKENS } = await import('../modules/claude/context/contextConstants');
      expect(perUse.slice(2).map((item) => item.tokens)).toEqual([
        RUN_NUDGE_MESSAGE.length + MID_RUN_MESSAGE_TOKENS,
        CONTEXT_NUDGE_MESSAGE.length + MID_RUN_MESSAGE_TOKENS,
      ]);

      const worker = await h.api(w.user, 'GET', `/api/v1/agents/${w.worker}`);
      const plain = worker.json.contextBreakdown as typeof manager.json.contextBreakdown;
      expect(plain.items.some((item: { kind: string }) => item.kind === 'hubTools')).toBe(false);
      expect(plain.perUse.map((item: { kind: string }) => item.kind)).toEqual([
        'interruptNote',
        'runNudge',
        'contextNudge',
      ]);
      // a nudge switched off is not listed
      await h.api(w.user, 'PATCH', '/api/v1/settings', { runNudgeSeconds: 0 });
      const off = (await h.api(w.user, 'GET', `/api/v1/agents/${w.worker}`)).json.contextBreakdown;
      await h.api(w.user, 'PATCH', '/api/v1/settings', { runNudgeSeconds: null });
      expect(off.perUse.map((item: { kind: string }) => item.kind)).toEqual([
        'interruptNote',
        'contextNudge',
      ]);
    },
    LIVENESS,
  );
});
