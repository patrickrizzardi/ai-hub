import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import type { HubToolName } from '../../shared/validation/Claude';
import { hubToolsFor } from '../modules/claude/tools';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { everyGitApproval, startHarness } from './harness';
import type { Harness } from './harness';
import { GITHUB_LOG_STORAGE_ORIGIN } from './routeGithubOrigins';
import { deliverSigned, settleDeliveries, until } from './webhookDelivery';

const TOOLS = [
  'mcp__hub__watch_run',
  'mcp__hub__wait_for_run',
  'mcp__hub__workflow_dispatch',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

const SLUG = 'octo/deploys';

let h: Harness;
let api: FakeGithub;
const world = { user: 0, account: 0, project: 0, agent: 0 };
const inboxes = new Map<string, Array<string>>();

const plain = (text: string): string =>
  text.replace(/^Text between ⟦[0-9a-f]{8}⟧ and .*\n/, '').replaceAll(/⟦\/?[0-9a-f]{8}⟧/g, '');

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  world.account = await h.newAccount(world.user);
  await h.newGitToken(world.user);
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const { mkdir } = await import('node:fs/promises');
  const workspace = newWorkspacePath();
  await mkdir(workspace, { recursive: true });
  world.project = (
    await Project.create({
      userId: world.user,
      name: 'Deploys',
      githubUrl: `https://github.com/${SLUG}`,
      workspacePath: workspace,
      gitApprovals: everyGitApproval(false),
    })
  ).id;
  world.agent = await h.newAgent(world.user, {
    name: 'Watcher',
    tools: [...TOOLS],
    projectIds: [world.project],
  });
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

interface Caller {
  sessionId: string;
  messages: Array<string>;
  call: (tool: Tool, input?: Record<string, unknown>) => Promise<{ text: string; error: boolean }>;
}

const WAIT_TEN_MINUTES: HubToolLimits = { toolTimeoutMs: 603_000, waitMs: 600_000 };

const caller = async (limits: HubToolLimits = WAIT_TEN_MINUTES): Promise<Caller> => {
  const { default: Session } = await import('../database/models/Session');
  const { setInbox } = await import('../modules/sessions/inbox');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: world.account,
    userId: world.user,
    agentId: world.agent,
    projectId: world.project,
  });
  const messages: Array<string> = [];
  inboxes.set(sessionId, messages);
  setInbox(sessionId, async (text) => {
    messages.push(text);
  });
  const ops = opsMadeElsewhere(
    { userId: world.user, sessionId, agentId: world.agent },
    limits,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    messages,
    call: async (tool, input = {}) => {
      const definition = set.tools[set.names.indexOf(tool)];
      if (definition === undefined) throw new Error(`no ${tool}`);
      const result = (await definition.handler(input, {})) as ToolText;
      return {
        text: plain(result.content.map(({ text }) => text).join('\n')),
        error: result.isError === true,
      };
    },
  };
};

const collect = async (): Promise<number> => {
  const { collectRunWatches } = await import('../modules/ciRunWatch/collector');
  const { runWatchDeps } = await import('../modules/sessions/runWatchDelivery');
  return collectRunWatches(runWatchDeps);
};

interface RunState {
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | null;
}

const runAnswer = (id: number, state: RunState, createdAt = new Date().toISOString()): object => ({
  id,
  name: 'Deploy',
  event: 'push',
  status: state.status,
  conclusion: state.conclusion ?? null,
  html_url: `https://github.com/${SLUG}/actions/runs/${id}`,
  head_sha: 'c'.repeat(40),
  head_branch: 'main',
  created_at: createdAt,
});

const routeRun = (id: number, state: RunState): void => {
  api.route('GET', `/repos/${SLUG}/actions/runs/${id}`, { body: runAnswer(id, state) });
  const jobConclusion = state.conclusion ?? null;
  api.route('GET', `/repos/${SLUG}/actions/runs/${id}/jobs`, {
    body: {
      jobs: [
        { id: id * 10, name: 'build', status: 'completed', conclusion: 'success' },
        { id: id * 10 + 1, name: 'ship', status: state.status, conclusion: jobConclusion },
      ],
    },
  });
};

const routeFailingLog = (jobId: number): void => {
  api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}`, {
    body: {
      id: jobId,
      name: 'ship',
      conclusion: 'failure',
      steps: [
        { name: 'Checkout', conclusion: 'success', started_at: '2026-11-01T10:00:00Z' },
        { name: 'Deploy', conclusion: 'failure', started_at: '2026-11-01T10:01:00Z' },
      ],
    },
  });
  const checkout = Array.from({ length: 20 }, (_, n) => `2026-11-01T10:00:05Z checkout ${n}`);
  const deploy = Array.from({ length: 400 }, (_, n) => `2026-11-01T10:01:05Z deploy line ${n + 1}`);
  api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}/logs`, {
    status: 302,
    headers: { location: `${GITHUB_LOG_STORAGE_ORIGIN}/blob/${jobId}` },
  });
  api.route('GET', `/blob/${jobId}`, { body: [...checkout, ...deploy].join('\n') });
};

const hubMessage = (messages: Array<string>): string => plain(messages.join('\n'));

const watchRows = async (sessionId: string): Promise<Array<{ runId: number | null }>> =>
  sequelize.query(`SELECT "runId" FROM "ciRunWatches" WHERE "sessionId" = $1`, {
    bind: [sessionId],
    type: QueryTypes.SELECT,
  });

describe('watch_run', () => {
  test('Medium: finish message lost or sent twice: a watched run that succeeds sends one message with its conclusion, address and jobs', async () => {
    const session = await caller();
    routeRun(7001, { status: 'in_progress' });
    const watched = await session.call('mcp__hub__watch_run', { runId: 7001 });
    expect(watched.error).toBe(false);
    expect(watched.text).toContain('Watching run 7001');
    await collect();
    expect(session.messages).toHaveLength(0);
    routeRun(7001, { status: 'completed', conclusion: 'success' });
    await collect();
    await collect();
    expect(session.messages).toHaveLength(1);
    const text = hubMessage(session.messages);
    expect(text).toContain('Run 7001');
    expect(text).toContain('finished, success');
    expect(text).toContain(`https://github.com/${SLUG}/actions/runs/7001`);
    expect(text).toContain('job build: success');
    expect(api.requests.some((request) => request.path.includes('/logs'))).toBe(false);
  });
  test('Medium: failure with no reason: a watched run that fails sends the failing step log tail, 300 lines at most', async () => {
    const session = await caller();
    routeRun(7002, { status: 'in_progress' });
    await session.call('mcp__hub__watch_run', { runId: 7002 });
    routeRun(7002, { status: 'completed', conclusion: 'failure' });
    routeFailingLog(70_021);
    await collect();
    expect(session.messages).toHaveLength(1);
    const text = hubMessage(session.messages);
    expect(text).toContain('finished, failure');
    expect(text).toContain('Failing step Deploy');
    const kept = text.split('\n').filter((line) => line.startsWith('2026-'));
    expect(kept).toHaveLength(300);
    expect(kept[0]).toContain('deploy line 101');
    expect(text).not.toContain('checkout');
  });
  test('Medium: wrong run taken: workflow and branch skips an old finished run, binds to the next one to start and follows it to its end', async () => {
    const session = await caller();
    const runsPath = `/repos/${SLUG}/actions/workflows/deploy.yml/runs?branch=main&per_page=20`;
    api.route('GET', runsPath, {
      body: {
        workflow_runs: [
          runAnswer(6999, { status: 'completed', conclusion: 'success' }, '2020-01-01T00:00:00Z'),
        ],
      },
    });
    const watched = await session.call('mcp__hub__watch_run', {
      workflow: 'deploy.yml',
      branch: 'main',
    });
    expect(watched.error).toBe(false);
    expect(watched.text).toContain('has not started yet');
    await collect();
    expect(session.messages).toHaveLength(0);
    expect(await watchRows(session.sessionId)).toEqual([{ runId: null }]);
    api.route('GET', runsPath, {
      body: {
        workflow_runs: [
          runAnswer(7003, { status: 'in_progress' }),
          runAnswer(6999, { status: 'completed', conclusion: 'success' }, '2020-01-01T00:00:00Z'),
        ],
      },
    });
    routeRun(7003, { status: 'in_progress' });
    await collect();
    expect(await watchRows(session.sessionId)).toEqual([{ runId: 7003 }]);
    expect(session.messages).toHaveLength(0);
    routeRun(7003, { status: 'completed', conclusion: 'success' });
    await collect();
    expect(session.messages).toHaveLength(1);
    expect(hubMessage(session.messages)).toContain('Run 7003');
  });
  test('High: watch lost across a hub restart: a collector loaded after the watch was made delivers it', async () => {
    const session = await caller();
    routeRun(7004, { status: 'in_progress' });
    await session.call('mcp__hub__watch_run', { runId: 7004 });
    routeRun(7004, { status: 'completed', conclusion: 'success' });
    const restarted = (await import(
      `../modules/ciRunWatch/collector?restart=${crypto.randomUUID()}`
    )) as typeof import('../modules/ciRunWatch/collector');
    const { runWatchDeps } = await import('../modules/sessions/runWatchDelivery');
    await restarted.collectRunWatches(runWatchDeps);
    expect(session.messages).toHaveLength(1);
    expect(hubMessage(session.messages)).toContain('Run 7004');
  });
  test('Medium: watch that never fires: a run that has already finished is answered at once and not watched', async () => {
    const session = await caller();
    routeRun(7005, { status: 'completed', conclusion: 'success' });
    const watched = await session.call('mcp__hub__watch_run', { runId: 7005 });
    expect(watched.text).toContain('already finished');
    expect(watched.text).toContain('finished, success');
    expect(await watchRows(session.sessionId)).toEqual([]);
  });
  test.each([
    [{ runId: 1, workflow: 'deploy.yml', branch: 'main' }, 'not both and not neither'],
    [{}, 'not both and not neither'],
    [{ workflow: 'deploy.yml' }, 'go together'],
    [{ runId: 987_654 }, 'is not in'],
  ])('Low: unclear name given, refuses %j', async (input, words) => {
    const session = await caller();
    const answer = await session.call('mcp__hub__watch_run', input);
    expect(answer.error).toBe(true);
    expect(answer.text).toContain(words);
  });
});

describe('a run started with workflow_dispatch', () => {
  const dispatchRoutes = (workflowRuns: Array<object>): void => {
    api.route('GET', `/repos/${SLUG}/git/ref/heads/main`, {
      body: { object: { sha: 'e'.repeat(40) } },
    });
    api.route('POST', `/repos/${SLUG}/actions/workflows/deploy.yml/dispatches`, {});
    api.route(
      'GET',
      `/repos/${SLUG}/actions/workflows/deploy.yml/runs?event=workflow_dispatch&branch=main&per_page=10`,
      { body: { workflow_runs: workflowRuns } },
    );
  };
  test('High: duplicate wake: a dispatched run is watched for the agent, and watch_run on it too gives one message', async () => {
    const session = await caller();
    dispatchRoutes([{ ...runAnswer(7006, { status: 'queued' }) }]);
    const started = await session.call('mcp__hub__workflow_dispatch', {
      workflow: 'deploy.yml',
      branch: 'main',
      reason: 'ship',
    });
    expect(started.error).toBe(false);
    expect(started.text).toContain('You will get a hub message when the run finishes.');
    expect(await watchRows(session.sessionId)).toEqual([{ runId: 7006 }]);
    routeRun(7006, { status: 'queued' });
    const again = await session.call('mcp__hub__watch_run', { runId: 7006 });
    expect(again.text).toContain('already watch');
    routeRun(7006, { status: 'completed', conclusion: 'success' });
    await collect();
    await collect();
    expect(session.messages).toHaveLength(1);
  });
  test('High: duplicate wake: an unbound auto watch that finds a run the session also watches sends one message', async () => {
    const session = await caller();
    dispatchRoutes([]);
    const started = await session.call('mcp__hub__workflow_dispatch', {
      workflow: 'deploy.yml',
      branch: 'main',
      reason: 'ship',
    });
    expect(started.text).toContain('You will get a hub message when the run finishes.');
    expect(await watchRows(session.sessionId)).toEqual([{ runId: null }]);
    routeRun(7007, { status: 'in_progress' });
    await session.call('mcp__hub__watch_run', { runId: 7007 });
    api.route('GET', `/repos/${SLUG}/actions/workflows/deploy.yml/runs?branch=main&per_page=20`, {
      body: { workflow_runs: [runAnswer(7007, { status: 'in_progress' })] },
    });
    await collect();
    expect(await watchRows(session.sessionId)).toEqual([{ runId: 7007 }]);
    routeRun(7007, { status: 'completed', conclusion: 'success' });
    await collect();
    expect(session.messages).toHaveLength(1);
  });
});

const fastClock = (): { restore: () => void } => {
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((
    callback: () => void,
    ms?: number,
  ) => {
    if (!(new Error().stack ?? '').includes('pause')) return real(callback, ms);
    setSystemTime(new Date(Date.now() + (ms ?? 0)));
    queueMicrotask(callback);
    return real(() => undefined, 0);
  }) as unknown as typeof setTimeout);
  return {
    restore: () => {
      spy.mockRestore();
      setSystemTime();
    },
  };
};

describe('wait_for_run', () => {
  test('Medium: failure with no reason: wait_for_run returns a finished failed run with the failing step log tail', async () => {
    const session = await caller();
    routeRun(7008, { status: 'completed', conclusion: 'failure' });
    routeFailingLog(70_081);
    const answer = await session.call('mcp__hub__wait_for_run', { runId: 7008 });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('finished, failure');
    expect(answer.text).toContain('Failing step Deploy');
  });
  test('Medium: wait with no end: a run still going at the cap is shown as it stands', async () => {
    const session = await caller({ toolTimeoutMs: 63_000, waitMs: 60_000 });
    routeRun(7009, { status: 'in_progress' });
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_run', { runId: 7009 })).text;
    } finally {
      clock.restore();
    }
    expect(text).toContain('Stopped waiting after 1 minutes');
    expect(text).toContain('not finished, in_progress');
  });
});

describe('who holds the tools', () => {
  test.each([['mcp__hub__ci_runs'], ['mcp__hub__pr_checks'], ['Bash']])(
    'an agent whose tool list names %s is granted watch_run and wait_for_run',
    async (named) => {
      const { grantedHubTools } = await import('../modules/org/reach');
      const agent = await h.newAgent(world.user, { name: `Holder ${named}`, tools: [named] });
      const granted = await grantedHubTools(world.user, agent, null);
      expect(granted).toContain('mcp__hub__watch_run');
      expect(granted).toContain('mcp__hub__wait_for_run');
    },
  );
});

const workflowRunDelivery = (runId: number): object => ({
  action: 'completed',
  repository: { full_name: SLUG },
  workflow_run: { id: runId, head_sha: 'c'.repeat(40), head_branch: 'main' },
});

describe('a workflow_run delivery', () => {
  test('High: a finished run reported only when the 30 second timer comes round: a signed delivery for it delivers the watch within seconds', async () => {
    const { startRunWatchCollection } = await import('../modules/ciRunWatch/collector');
    const { runWatchDeps } = await import('../modules/sessions/runWatchDelivery');
    const stopCollection = startRunWatchCollection(runWatchDeps);
    const session = await caller();
    routeRun(7101, { status: 'in_progress' });
    await session.call('mcp__hub__watch_run', { runId: 7101 });
    expect(session.messages).toHaveLength(0);
    routeRun(7101, { status: 'completed', conclusion: 'success' });

    const answer = await deliverSigned(world.user, 'workflow_run', workflowRunDelivery(7101));

    expect(answer).toEqual({ status: 202, handled: true });
    await until(() => session.messages.length === 1);
    expect(hubMessage(session.messages)).toContain('Run 7101');
    expect(hubMessage(session.messages)).toContain('finished, success');
    await settleDeliveries();
    stopCollection();
  });

  test('High: wait_for_run sleeping out its whole backup interval after the run finished: a signed delivery wakes it, with the project verified and the interval two minutes', async () => {
    const { setWebhookVerified } = await import('../modules/githubEvents');
    setWebhookVerified(world.project, true);
    try {
      const session = await caller();
      routeRun(7102, { status: 'in_progress' });
      const waiting = session.call('mcp__hub__wait_for_run', { runId: 7102 });
      await until(() =>
        api.requests.some(({ path }) => path === `/repos/${SLUG}/actions/runs/7102`),
      );
      await Bun.sleep(100);
      routeRun(7102, { status: 'completed', conclusion: 'success' });
      const startedAt = Date.now();

      await deliverSigned(world.user, 'workflow_run', workflowRunDelivery(7102));
      const answer = await waiting;

      expect(answer.text).toContain('finished, success');
      expect(Date.now() - startedAt).toBeLessThan(10_000);
    } finally {
      setWebhookVerified(world.project, false);
      await settleDeliveries();
    }
  });
});
