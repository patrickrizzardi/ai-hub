import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import { hubToolsToMeasure } from '../modules/claude/tools';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { createGithubApi, GithubError } from '../modules/github/client';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { everyGitApproval, startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';
import { GITHUB_API_ORIGIN, GITHUB_LOG_STORAGE_ORIGIN } from './routeGithubOrigins';
import { storeConversationMarker } from './storingTranscript';
import { deliverSigned, settleDeliveries, until } from './webhookDelivery';

/*
 * The CI tools and the token's way out of the remote tools, end to end (sessions/hubGitCi.ts,
 * modules/github/client.ts, the git_push path): each tool called through the handler a run is
 * served, for a real session's worktree in a real database, against a fake GitHub REST API and a
 * real git smart HTTP server standing in for github.com (fakeGithub.ts). The git server sits
 * behind a pass-through a test can turn into one that prints back what it was sent. The one thing
 * replaced beside GitHub is the clock wait_for_checks polls on: its pauses end at once and move
 * the system time on by what they would have waited, so a ten-minute wait takes milliseconds.
 *
 * High tier: the token never in an answer, a log or a request to another address; the verdict
 * wait_for_checks gives a merge decision. Medium tier: ci_logs, one flow.
 */

const holds: Array<() => void> = [];

// A turn whose message is HOLD stays running until it is cancelled, as a run calling a tool does.
const runner: typeof startTurn = (prompt) => {
  const text = typeof prompt === 'string' ? prompt : prompt.join('\n');
  const ended = Promise.withResolvers<boolean>();
  if (text.includes('HOLD'))
    holds.push(() => {
      ended.resolve(true);
    });
  else ended.resolve(false);
  return {
    send: () => null,
    cancel: () => {
      ended.resolve(true);
    },
    done: ended.promise.then((cancelled) => ({
      blocks: [],
      resultUuid: crypto.randomUUID(),
      isError: false,
      terminalReason: null,
      failure: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: null,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
      cancelled,
    })),
  };
};

const TOOLS = [
  'mcp__hub__worktree_create',
  'mcp__hub__git_commit',
  'mcp__hub__git_push',
  'mcp__hub__git_diff',
  'mcp__hub__ci_logs',
  'mcp__hub__wait_for_checks',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__pr_list',
  'mcp__hub__pr_diff',
  'mcp__hub__ci_runs',
  'mcp__hub__workflow_dispatch',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

const OWNER = 'octo';
const SLUG = `${OWNER}/ci`;
const HEADER = Buffer.from(`x-access-token:${TEST_GITHUB_TOKEN}`).toString('base64');

let h: Harness;
let host: GitHost;
let api: FakeGithub;
// the git server's front: passes every request on to `host`, or with `echo` set answers it by
// printing back the Authorization header it carried and the token inside it, as git's
// "remote error" line
const front = { url: '', echo: false, stop: async (): Promise<void> => undefined };
const world = { user: 0, agent: 0, project: 0, account: 0 };

const startFront = (): void => {
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (!front.echo) {
        return fetch(`${host.url}${url.pathname}${url.search}`, {
          method: request.method,
          headers: request.headers,
          body: request.method === 'GET' ? null : await request.arrayBuffer(),
        });
      }
      const authorization = request.headers.get('authorization') ?? '';
      const decoded = Buffer.from(authorization.replace(/^Basic /, ''), 'base64').toString('utf8');
      const line = `ERR you sent ${authorization} (${decoded})\n`;
      return new Response(`${(line.length + 4).toString(16).padStart(4, '0')}${line}`, {
        headers: {
          'content-type': `application/x-${url.searchParams.get('service') ?? 'git-upload-pack'}-advertisement`,
        },
      });
    },
  });
  front.url = `http://127.0.0.1:${server.port}`;
  front.stop = async () => {
    await server.stop(true);
  };
};

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  startFront();
  h = await startHarness({ runner, githubApi: api.url, gitRemote: front.url });
});

afterAll(async () => {
  for (const release of holds) release();
  await Bun.sleep(50);
  await h.stop();
  await host.stop();
  await api.stop();
  await front.stop();
});

let seeded: Promise<void> | null = null;

// The project, its owner and agent, made once by the first caller rather than in beforeAll, which
// has the same 1 second budget a test has and already starts the harness.
const seed = async (): Promise<void> => {
  await host.repo(OWNER, 'ci');
  api.route('GET', `/repos/${SLUG}`, {
    body: { default_branch: 'main', allow_squash_merge: true },
  });
  api.route('GET', `/repos/${SLUG}/pulls`, { body: [] });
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
      name: 'CI',
      githubUrl: `https://github.com/${SLUG}`,
      workspacePath: workspace,
      gitApprovals: everyGitApproval(false),
    })
  ).id;
  world.agent = await h.newAgent(world.user, {
    name: 'Coder',
    tools: [...TOOLS],
    projectIds: [world.project],
  });
};

interface Caller {
  sessionId: string;
  call: (tool: Tool, input?: Record<string, unknown>) => Promise<{ text: string; error: boolean }>;
}

// A new session of the agent, its tools built under `limits` (the hub's own when left out).
// An answer without the fence the hub wraps outside text in (sessions/hubGitContext.ts), so a
// test reads the words; the fence itself is tested in worktree-tools.test.ts.
const plain = (text: string): string =>
  text.replace(/^Text between ⟦[0-9a-f]{8}⟧ and .*\n/, '').replaceAll(/⟦\/?[0-9a-f]{8}⟧/g, '');

const caller = async (limits?: HubToolLimits): Promise<Caller> => {
  seeded ??= seed();
  await seeded;
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { hubToolLimits } = await import('../modules/claude/tools/settings');
  const { hubSettings } = await import('../modules/settings/hubSettings');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: world.account,
    userId: world.user,
    agentId: world.agent,
    projectId: world.project,
  });
  await storeConversationMarker(sessionId);
  const used = limits ?? hubToolLimits(await hubSettings());
  const ops = opsMadeElsewhere(
    { userId: world.user, sessionId, agentId: world.agent },
    used,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, used);
  return {
    sessionId,
    call: async (tool, input = {}) => {
      const { runningTurn } = await import('../modules/sessions/turns');
      if (runningTurn(sessionId) === undefined) {
        const { dispatch } = await import('../modules/sessions/dispatch');
        await dispatch({
          userId: world.user,
          sessionId,
          text: 'HOLD',
          skipRelevance: true,
          attach: () => () => undefined,
        });
      }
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

// Each withPull's own pull request number and head sha, counted up, so every route a test sets on
// them is that test's alone and a failing run names the same ones again.
let pulls = 100;

/*
 * A session with a worktree whose pull request GitHub answers as open at `sha`.
 */
const withPull = async (
  limits?: HubToolLimits,
): Promise<{ session: Caller; sha: string; path: string }> => {
  const session = await caller(limits);
  const branch = `agent/ci-${crypto.randomUUID().slice(0, 8)}`;
  expect((await session.call('mcp__hub__worktree_create', { branch })).error).toBe(false);
  pulls += 1;
  const number = pulls;
  const sha = number.toString(16).padStart(40, 'a');
  const { default: Worktree } = await import('../database/models/Worktree');
  await Worktree.update({ prNumber: number }, { where: { sessionId: session.sessionId } });
  const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
  api.route('GET', `/repos/${SLUG}/pulls/${number}`, {
    body: { number, state: 'open', head: { ref: branch, sha }, base: { ref: 'main' } },
  });
  return { session, sha, path: row?.path ?? '' };
};

describe('ci_logs', () => {
  // Bug caught: the answer taken from the log's start or from before the failing step, more than
  // 300 lines of it handed back, or the owner's token printed by a job passed on to the agent.
  // Tier: Medium (one flow); the token, High.
  test("reads the failing step's last 300 lines, the owner's token taken out", async () => {
    const { session, sha } = await withPull();
    const jobId = 600_001;
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}`, {
      body: {
        id: jobId,
        name: 'test',
        head_sha: sha,
        conclusion: 'failure',
        steps: [
          { name: 'Install', conclusion: 'success', started_at: '2026-11-01T10:00:00Z' },
          { name: 'Run tests', conclusion: 'failure', started_at: '2026-11-01T10:01:00Z' },
        ],
      },
    });
    const install = Array.from({ length: 50 }, (_, n) => `2026-11-01T10:00:05Z install ${n}`);
    const run = Array.from({ length: 400 }, (_, n) => `2026-11-01T10:01:05Z run line ${n + 1}`);
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}/logs`, {
      status: 302,
      headers: { location: `${GITHUB_LOG_STORAGE_ORIGIN}/blob/${jobId}` },
    });
    api.route('GET', `/blob/${jobId}`, {
      body: [...install, ...run, `2026-11-01T10:01:09Z echo token ${TEST_GITHUB_TOKEN}`].join('\n'),
    });
    const { text, error } = await session.call('mcp__hub__ci_logs', { jobId });
    expect(error).toBe(false);
    expect(text).toContain('Failing step Run tests');
    const kept = text.split('\n').filter((line) => line.startsWith('2026-'));
    expect(kept).toHaveLength(300);
    expect(kept[0]).toContain('run line 102');
    expect(text).not.toContain('run line 101\n');
    expect(text).not.toContain('install');
    expect(text).toContain('echo token');
    expect(text).not.toContain(TEST_GITHUB_TOKEN);
  });

  // Bug caught: ci_logs refusing a deploy job (a run on the default branch, with no pull request) or
  // needing a worktree, so an agent sees a failed deploy and cannot read why. Tier: Medium.
  test('reads a job that belongs to no pull request, from a session with no worktree', async () => {
    const session = await caller();
    const jobId = 600_777;
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}`, {
      body: {
        id: jobId,
        name: 'deploy',
        head_sha: 'd'.repeat(40),
        conclusion: 'failure',
        steps: [{ name: 'Deploy', conclusion: 'failure', started_at: '2026-11-01T10:00:00Z' }],
      },
    });
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}/logs`, {
      status: 302,
      headers: { location: `${GITHUB_LOG_STORAGE_ORIGIN}/blob/${jobId}` },
    });
    api.route('GET', `/blob/${jobId}`, { body: '2026-11-01T10:00:05Z rsync failed: no space' });
    const { text, error } = await session.call('mcp__hub__ci_logs', { jobId });
    expect(error).toBe(false);
    expect(text).toContain('Failing step Deploy');
    expect(text).toContain('rsync failed: no space');
  });
});

/*
 * wait_for_checks' pauses (its setTimeout calls, or those made in the source file `file`; every other timer is left alone) end at once and
 * move the system time on by what they would have waited, which is recorded. Restored after.
 */
const fastClock = (file = 'hubGitCi'): { pauses: Array<number>; restore: () => void } => {
  const pauses: Array<number> = [];
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((
    callback: () => void,
    ms?: number,
  ) => {
    if (!(new Error().stack ?? '').includes(file)) return real(callback, ms);
    pauses.push(ms ?? 0);
    setSystemTime(new Date(Date.now() + (ms ?? 0)));
    queueMicrotask(callback);
    return real(() => undefined, 0);
  }) as unknown as typeof setTimeout);
  return {
    pauses,
    restore: () => {
      spy.mockRestore();
      setSystemTime();
    },
  };
};

interface Poll {
  runs?: Array<{
    name: string;
    status: string;
    conclusion: string | null;
    id?: number;
    check_suite?: { id: number };
  }>;
  workflows?: Array<{ status: string; workflow_id?: number; check_suite_id?: number }>;
  remaining?: number;
}

// GitHub's answers for `sha`, one Poll per round of reads (the last repeated once they run out);
// returns how many rounds were read.
const routeChecks = (sha: string, polls: Array<Poll>): (() => number) => {
  let round = -1;
  const at = (): Poll => polls[Math.min(round, polls.length - 1)] ?? {};
  const headers = (): Record<string, string> => {
    const left = at().remaining;
    return left === undefined ? {} : { 'x-ratelimit-remaining': String(left) };
  };
  api.route('GET', `/repos/${SLUG}/commits/${sha}/check-runs`, () => {
    round += 1;
    return {
      body: {
        check_runs: (at().runs ?? []).map((run, index) => ({
          id: index + 1,
          app: { slug: 'github-actions' },
          ...run,
        })),
      },
      headers: headers(),
    };
  });
  api.route('GET', `/repos/${SLUG}/commits/${sha}/status`, () => ({
    body: { statuses: [] },
    headers: headers(),
  }));
  api.route('GET', `/repos/${SLUG}/actions/runs`, () => ({
    body: { workflow_runs: (at().workflows ?? []).map((run, index) => ({ id: index, ...run })) },
    headers: headers(),
  }));
  return () => round + 1;
};

const ONE_MINUTE: HubToolLimits = { toolTimeoutMs: 63_000, waitMs: 60_000 };

describe('wait_for_checks', () => {
  // Bug caught: "every check has finished" while a workflow run is still going (its jobs not yet
  // registered), or on the first finished poll, missing a job that registers a poll later. Tier:
  // High (the verdict a merge is decided on).
  test('finishes only once workflow runs are done and two polls agree', async () => {
    const { session, sha } = await withPull({ toolTimeoutMs: 123_000, waitMs: 120_000 });
    const build = { name: 'build', status: 'completed', conclusion: 'success' };
    const running = { runs: [build], workflows: [{ status: 'in_progress' }] };
    const rounds = routeChecks(sha, [
      running,
      running,
      running,
      { runs: [build], workflows: [{ status: 'completed' }] },
      { runs: [build, { ...build, name: 'late' }], workflows: [{ status: 'completed' }] },
    ]);
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
    } finally {
      clock.restore();
    }
    expect(text).toStartWith('Every check has finished.');
    expect(text).toContain('Actions job: late');
    expect(rounds()).toBe(6);
    expect(clock.pauses).toEqual([15_000, 15_000, 15_000, 15_000, 15_000]);
  });

  // Bug caught: a job name listed twice for one head (a cancelled run and its newer rerun), or a
  // same-named job of a different workflow dropped as if it were a rerun. Tier: High (the verdict
  // a merge is decided on).
  test('lists each job once by its newest run in its workflow, and keeps same-named jobs of other workflows', async () => {
    const { session, sha } = await withPull();
    const run = (
      id: number,
      suite: number,
      conclusion: string,
    ): NonNullable<Poll['runs']>[number] => ({
      id,
      name: 'test',
      status: 'completed',
      conclusion,
      check_suite: { id: suite },
    });
    routeChecks(sha, [
      {
        runs: [run(1, 10, 'cancelled'), run(2, 11, 'success'), run(3, 20, 'failure')],
        workflows: [
          { status: 'completed', workflow_id: 100, check_suite_id: 10 },
          { status: 'completed', workflow_id: 100, check_suite_id: 11 },
          { status: 'completed', workflow_id: 200, check_suite_id: 20 },
        ],
      },
    ]);
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
    } finally {
      clock.restore();
    }
    expect(text).toContain('1 passed, 1 failed');
    expect(text).not.toContain('cancelled');
  });

  // Bug caught: a commit no CI runs on waited on until the timeout, reported as "every check
  // has finished" with nothing checked, or called checkless before 30 seconds since the push have
  // passed (CI that registers its first job late read as no CI). Tier: High.
  test('says no checks registered when none appear, 30 seconds after the push at the earliest', async () => {
    const { session, sha } = await withPull(ONE_MINUTE);
    routeChecks(sha, [{}]);
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
    } finally {
      clock.restore();
    }
    expect(text).toStartWith('No checks registered');
    expect(clock.pauses.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(30_000);
    expect(clock.pauses).toEqual([15_000, 15_000]);
  });

  // Bug caught: "every check has finished" given on two agreeing polls inside the first 30 seconds
  // after the push, missing a job that registers at 30 seconds. Tier: High (the merge verdict).
  test('waits 30 seconds since the push before calling a stable set finished', async () => {
    const { session, sha } = await withPull({ toolTimeoutMs: 123_000, waitMs: 120_000 });
    const build = { name: 'build', status: 'completed', conclusion: 'success' };
    const late = { ...build, name: 'late' };
    routeChecks(sha, [{ runs: [build] }, { runs: [build] }, { runs: [build, late] }]);
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
    } finally {
      clock.restore();
    }
    expect(text).toStartWith('Every check has finished.');
    expect(text).toContain('Actions job: late');
    expect(clock.pauses).toEqual([15_000, 15_000, 15_000]);
  });

  // Bug caught: a wait that runs past its limit (the CLI's timeout error instead of an answer),
  // or polls at full speed with GitHub's hourly budget nearly spent. Tier: High.
  test('backs off when few requests are left, and stops at its limit', async () => {
    const { session, sha } = await withPull({ toolTimeoutMs: 153_000, waitMs: 150_000 });
    routeChecks(sha, [
      {
        runs: [{ name: 'build', status: 'in_progress', conclusion: null }],
        remaining: 10,
      },
    ]);
    const clock = fastClock();
    const started = Date.now();
    let text = '';
    let elapsed = 0;
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
      elapsed = Date.now() - started;
    } finally {
      clock.restore();
    }
    expect(text).toStartWith('Stopped waiting after');
    // two full low-budget pauses, then what was left of the limit less the time one more poll is
    // given (20 s), so the answer is in before the tool's cap (less the real time the calls took)
    expect(clock.pauses.slice(0, 2)).toEqual([60_000, 60_000]);
    expect(clock.pauses).toHaveLength(3);
    expect(clock.pauses[2]).toBeGreaterThan(9_000);
    expect(clock.pauses[2]).toBeLessThanOrEqual(10_000);
    expect(elapsed).toBeGreaterThanOrEqual(130_000);
    expect(elapsed).toBeLessThan(131_000);
  });
});

describe('wait_for_checks and a check delivery', () => {
  test('a signed check_run delivery wakes the wait, which then confirms the finished set and answers', async () => {
    const { setWebhookVerified } = await import('../modules/githubEvents');
    const { session, sha } = await withPull({ toolTimeoutMs: 603_000, waitMs: 600_000 });
    setWebhookVerified(world.project, true);
    const build = { name: 'build', status: 'completed', conclusion: 'success' };
    const rounds = routeChecks(sha, [
      { runs: [{ ...build, status: 'in_progress', conclusion: null }] },
      { runs: [build] },
    ]);
    try {
      const waiting = session.call('mcp__hub__wait_for_checks');
      await until(() => rounds() === 1);
      setSystemTime(new Date(Date.now() + 31_000));
      const startedAt = Date.now();

      await deliverSigned(world.user, 'check_run', {
        action: 'completed',
        repository: { full_name: SLUG },
        check_run: { head_sha: sha },
      });
      const { text } = await waiting;

      expect(text).toStartWith('Every check has finished.');
      expect(rounds()).toBe(3);
      expect(Date.now() - startedAt).toBeLessThan(15_000);
    } finally {
      setSystemTime();
      setWebhookVerified(world.project, false);
      await settleDeliveries();
    }
  });
});

describe('wait_for_checks under a hold', () => {
  // Bug caught (Chief, 2026-11-30): a Pause waits for the running tool call, so a wait_for_checks
  // that ignored the hold on its own session kept the pause "pausing" for the whole wait limit. A
  // hold standing when the wait begins answers after one look at the checks. High tier (hold state).
  test('a hold standing when the wait begins answers at once with the checks as they are', async () => {
    const { session, sha } = await withPull({ toolTimeoutMs: 123_000, waitMs: 120_000 });
    const rounds = routeChecks(sha, [
      { runs: [{ name: 'build', status: 'in_progress', conclusion: null }] },
    ]);
    const { pauseSession } = await import('../modules/sessions/pause');
    await pauseSession(world.user, session.sessionId, { by: 'owner' });
    const clock = fastClock();
    let text = '';
    try {
      text = (await session.call('mcp__hub__wait_for_checks')).text;
    } finally {
      clock.restore();
    }
    expect(text).toStartWith('Stopped waiting because this session was paused or stopped');
    expect(text).toContain('Actions job: build');
    expect(rounds()).toBe(1);
  });
});

describe("the token's way out", () => {
  // Bug caught: the owner's token, or the header built from it, handed to the agent in a push's
  // answer or written to the log when GitHub's side prints it back. The control (the log saw the
  // echo) shows the server did print it. Tier: High (the token).
  test('a git server that prints the header back: the push answer and the log hold none of it', async () => {
    const { session, path } = await withPull();
    await writeFile(join(path, 'work.ts'), 'export const work = 1;\n');
    expect(
      (await session.call('mcp__hub__git_commit', { message: 'Work', paths: ['work.ts'] })).error,
    ).toBe(false);
    const logged: Array<string> = [];
    const error = spyOn(console, 'error').mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(' '));
    });
    front.echo = true;
    let pushed = { text: '', error: false };
    try {
      pushed = await session.call('mcp__hub__git_push');
    } finally {
      front.echo = false;
      error.mockRestore();
    }
    expect(pushed.error).toBe(true);
    expect(logged.some((text) => text.includes('you sent'))).toBe(true);
    for (const text of [pushed.text, ...logged]) {
      expect(text).not.toContain(TEST_GITHUB_TOKEN);
      expect(text).not.toContain(HEADER);
    }
  });
});

describe('the GitHub REST client', () => {
  // Bug caught: a redirect followed, sending the request (and, to the same origin, the token) to
  // an address GitHub's answer named. Tier: High (the token).
  test('a redirect is refused, and the address it names is never asked', async () => {
    const reached: Array<string | null> = [];
    const target = Bun.serve({
      port: 0,
      fetch: (request) => {
        reached.push(request.headers.get('authorization'));
        return Response.json({ ok: true });
      },
    });
    const redirecting = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(null, {
          status: 302,
          headers: { location: `http://127.0.0.1:${target.port}/repos/x/y` },
        }),
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const client = createGithubApi(`http://127.0.0.1:${redirecting.port}`);
      const failed = await client.request(TEST_GITHUB_TOKEN, 'GET', '/repos/x/y').then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(failed).toBeInstanceOf(GithubError);
      expect(reached).toEqual([]);
    } finally {
      warn.mockRestore();
      await redirecting.stop(true);
      await target.stop(true);
    }
  });
});

describe('round two: GitHub answers read right', () => {
  // Bug caught: GitHub's secondary rate limit (a 403 with retry-after, requests still left) read as
  // a permission the token lacks, sending the owner to change scopes that are fine. Tier: Medium.
  test('a 403 with retry-after is the rate limit, not a permission', async () => {
    const { refusalOf } = await import('../modules/github/client');
    const limited = refusalOf(
      403,
      new Headers({ 'retry-after': '60', 'x-ratelimit-remaining': '4000' }),
      { message: 'You have exceeded a secondary rate limit' },
    );
    expect([limited.kind, limited.message.includes('rate limit')]).toEqual(['rateLimited', true]);
  });

  // Bug caught: a job's log read from any Azure blob host rather than GitHub's own log storage.
  // Tier: High (where the hub fetches from).
  test.each([
    ['https://productionresultssa19.blob.core.windows.net/x', true],
    ['https://pipelines.actions.githubusercontent.com/x', true],
    ['https://evil.blob.core.windows.net/x', false],
    ['http://productionresultssa19.blob.core.windows.net/x', false],
  ])('a log at %s is read: %p', async (location, read) => {
    const redirecting = Bun.serve({
      port: 0,
      fetch: () => new Response(null, { status: 302, headers: { location } }),
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const realFetch = globalThis.fetch;
    // the storage hosts are not reached from a test: a request to one answers here
    const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit,
    ) =>
      String(input).startsWith(location)
        ? new Response('log line\n')
        : realFetch(input, init)) as typeof fetch);
    try {
      const client = createGithubApi(`http://127.0.0.1:${redirecting.port}`);
      const outcome = await client.jobLog(TEST_GITHUB_TOKEN, 'o/r', 1, 1000).then(
        (text) => text,
        (caught: unknown) => (caught instanceof GithubError ? null : caught),
      );
      expect(outcome === 'log line\n').toBe(read);
    } finally {
      fetched.mockRestore();
      warn.mockRestore();
      await redirecting.stop(true);
    }
  });

  // Bug caught: a failing step found by comparing timestamps as text, so a line stamped with
  // fractions of a second ("…:00.5Z") sorts before the step's start ("…:00Z") and is cut. Tier:
  // Medium.
  test('ci_logs finds the failing step by time, not by text', async () => {
    const { session, sha } = await withPull();
    const jobId = 700_001;
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}`, {
      body: {
        id: jobId,
        name: 't',
        head_sha: sha,
        conclusion: 'failure',
        steps: [{ name: 'Run', conclusion: 'failure', started_at: '2026-11-01T10:01:00Z' }],
      },
    });
    api.route('GET', `/repos/${SLUG}/actions/jobs/${jobId}/logs`, {
      status: 302,
      headers: { location: `${GITHUB_LOG_STORAGE_ORIGIN}/blob/${jobId}` },
    });
    api.route('GET', `/blob/${jobId}`, {
      body: '2026-11-01T10:00:59.9Z before\n2026-11-01T10:01:00.5Z first failing line\n',
    });
    const { text } = await session.call('mcp__hub__ci_logs', { jobId });
    expect(text).toContain('first failing line');
    expect(text).not.toContain('before');
  });

  // Bug caught: one refused rerun stopping the rest, and the answer not saying which went.
  // Tier: Medium.
  test('ci_rerun_failed goes on after a refused rerun and says which', async () => {
    const { session, sha } = await withPull();
    api.route('GET', `/repos/${SLUG}/actions/runs`, {
      body: {
        workflow_runs: [
          { id: 81, name: 'one', status: 'completed', conclusion: 'failure' },
          { id: 82, name: 'two', status: 'completed', conclusion: 'failure' },
        ],
      },
    });
    api.route('POST', `/repos/${SLUG}/actions/runs/81/rerun-failed-jobs`, {
      status: 403,
      body: { message: 'nope' },
    });
    api.route('POST', `/repos/${SLUG}/actions/runs/82/rerun-failed-jobs`, {
      status: 201,
      body: {},
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { text } = await session.call('mcp__hub__ci_rerun_failed');
      expect(text).toContain('workflow run (two)');
      expect(text).toContain('Not rerun: one');
      expect(sha).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('git_diff base', () => {
  // Bug caught (card #1561): the base read from the hub's copy of GitHub's branches as of the last
  // fetch, so work that reached main on GitHub since (here the branch's own commit) still showed as
  // a change of the branch. Tier: Medium (one flow); the refusal on a failed fetch, High-adjacent
  // (a diff against an old base presented as current).
  test('fetches the base from GitHub first, and refuses when it cannot', async () => {
    const session = await caller();
    const branch = `agent/diff-${crypto.randomUUID().slice(0, 8)}`;
    expect((await session.call('mcp__hub__worktree_create', { branch })).error).toBe(false);
    const { default: Worktree } = await import('../database/models/Worktree');
    const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
    const path = row?.path ?? '';
    await writeFile(join(path, 'work.ts'), 'export const work = 1;\n');
    expect(
      (await session.call('mcp__hub__git_commit', { message: 'Work', paths: ['work.ts'] })).error,
    ).toBe(false);
    expect((await session.call('mcp__hub__git_diff', { mode: 'base' })).text).toContain('work.ts');

    // the branch's commit reaches main on GitHub; the hub has not fetched since
    const bare = join(host.root, OWNER, 'ci.git');
    await git(bare, ['fetch', '--quiet', path, `+${branch}:refs/heads/main`]);
    const fresh = await session.call('mcp__hub__git_diff', { mode: 'base' });
    expect(fresh.error).toBe(false);
    expect(fresh.text).toContain('No committed changes');

    // GitHub unreachable: no diff is run against the old base
    front.echo = true;
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const refused = await session.call('mcp__hub__git_diff', { mode: 'base' });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain('The diff was not run');
      expect(refused.text).toContain('fetching main from GitHub failed');
      expect(refused.text).not.toContain(TEST_GITHUB_TOKEN);
    } finally {
      front.echo = false;
      warn.mockRestore();
    }
  });
});

// The query pr_list sends, as GitHub's list endpoint is asked for it.
const listPath = (state: string, base?: string): string =>
  `/repos/${SLUG}/pulls?state=${state}&sort=updated&direction=desc&per_page=100${base === undefined ? '' : `&base=${base}`}`;

describe('pr_list', () => {
  // Bug caught (card #1561): a conflicting pull request shown as "unknown" because GitHub had not
  // worked it out on the first read, or an unworked-out one guessed instead of named. Tier: Medium
  // (one flow, the contract the agent answers "which open PRs conflict with main?" from).
  test('answers which open pull requests conflict, reads unknowns again, and names one still unknown', async () => {
    const session = await caller();
    const listed = (number: number, login: string): Record<string, unknown> => ({
      number,
      state: 'open',
      title: `Change ${number}`,
      user: { login },
      head: { ref: `feat/${number}`, sha: 'a'.repeat(40) },
      base: { ref: 'main' },
    });
    const reads = new Map<number, number>();
    const readRoute = (number: number, answers: Array<Record<string, unknown>>): void => {
      api.route('GET', `/repos/${SLUG}/pulls/${number}`, () => {
        const at = reads.get(number) ?? 0;
        reads.set(number, at + 1);
        return {
          body: {
            ...listed(number, 'x'),
            ...(answers[Math.min(at, answers.length - 1)] ?? {}),
          },
        };
      });
    };
    api.route('GET', listPath('open', 'main'), {
      body: [listed(701, 'alice'), listed(702, 'bob'), listed(703, 'alice'), listed(704, 'bob')],
    });
    readRoute(701, [{ mergeable: false, mergeable_state: 'dirty' }]);
    readRoute(702, [{ mergeable: true, mergeable_state: 'clean' }]);
    readRoute(703, [{ mergeable: null }, { mergeable: true, mergeable_state: 'behind' }]);
    readRoute(704, [{ mergeable: null }]);
    const clock = fastClock('hubGitPulls');
    try {
      const { text, error } = await session.call('mcp__hub__pr_list', { base: 'main' });
      expect(error).toBe(false);
      expect(text).toContain('Of 4 open: 1 conflict (#701), 2 do not, 1 unknown.');
      expect(text).toContain(
        '#701 open Change 701 by alice: feat/701 into main; merge: CONFLICTS (dirty)',
      );
      expect(text).toContain(
        '#703 open Change 703 by alice: feat/703 into main; merge: no conflicts (behind)',
      );
      expect(text).toContain(
        'Unknown: GitHub had not worked out whether #704 merges, after 4 reads',
      );
      expect(text).toContain('#704 open Change 704 by bob: feat/704 into main; merge: unknown');
      expect([reads.get(701), reads.get(703), reads.get(704)]).toEqual([1, 2, 4]);
      expect(clock.pauses).toEqual([1000, 2000, 3000]);
      const bobs = await session.call('mcp__hub__pr_list', { base: 'main', author: 'BOB' });
      expect(bobs.text).toContain('2 pull requests (open, into');
      expect(bobs.text).not.toContain('Change 701');
    } finally {
      clock.restore();
    }
  });
});

describe('pr_diff', () => {
  // Bug caught (card #1561): another pull request's changes not readable by number, a path filter
  // that lets other files through, a file GitHub gives no patch for dropped silently, or an answer
  // past the cap with no word of what is missing. Tier: Medium.
  test('shows the files and patches of a pull request by number, filtered by path, and cuts at the cap', async () => {
    const session = await caller();
    api.route('GET', `/repos/${SLUG}/pulls/710`, {
      body: {
        number: 710,
        state: 'open',
        title: 'Big change',
        head: { ref: 'feat/big', sha: 'b'.repeat(40) },
        base: { ref: 'main' },
      },
    });
    api.route('GET', `/repos/${SLUG}/pulls/710/files?per_page=100`, {
      body: [
        {
          filename: 'src/a.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          patch: '@@ -1 +1 @@\n-old\n+new',
        },
        {
          filename: 'docs/b.md',
          status: 'added',
          additions: 1,
          deletions: 0,
          patch: '@@ -0,0 +1 @@\n+docs',
        },
        { filename: 'logo.png', status: 'added', additions: 0, deletions: 0 },
        {
          filename: 'big.txt',
          status: 'added',
          additions: 9000,
          deletions: 0,
          patch: `@@\n${'x'.repeat(70_000)}`,
        },
      ],
    });
    const all = await session.call('mcp__hub__pr_diff', { number: 710 });
    expect(all.error).toBe(false);
    expect(all.text).toContain('4 changed files, +9002 -1');
    expect(all.text).toContain('+new');
    expect(all.text).toContain('logo.png');
    expect(all.text).toContain('no patch from GitHub');
    expect(all.text).toContain(
      '[cut off: the diff was longer than 60000 bytes; 1 of 4 files are not shown',
    );
    const some = await session.call('mcp__hub__pr_diff', { number: 710, paths: ['src'] });
    expect(some.text).toContain('1 changed file, +1 -1 (under the paths you named)');
    expect(some.text).toContain('+new');
    expect(some.text).not.toContain('docs');
    expect(
      (await session.call('mcp__hub__pr_diff', { number: 710, paths: ['../etc'] })).error,
    ).toBe(true);
  });
});

describe('ci_runs', () => {
  // Bug caught (card #1561): CI outside a pull request unreadable ("did the deploy run?" on main),
  // so the answer is the runs and jobs of a branch that has no pull request. Tier: Medium.
  test('lists the runs and jobs of a branch with no pull request', async () => {
    const session = await caller();
    api.route('GET', `/repos/${SLUG}/actions/runs?branch=release&per_page=5`, {
      body: {
        total_count: 7,
        workflow_runs: [
          {
            id: 9001,
            name: 'Deploy',
            event: 'push',
            status: 'completed',
            conclusion: 'success',
            head_sha: 'c'.repeat(40),
            created_at: '2026-12-01T10:00:00Z',
            html_url: 'https://github.com/x/runs/9001',
          },
          {
            id: 9002,
            name: 'Merge Queue Sync',
            event: 'schedule',
            status: 'in_progress',
            head_sha: 'd'.repeat(40),
            created_at: '2026-12-01T11:00:00Z',
          },
        ],
      },
    });
    api.route('GET', `/repos/${SLUG}/actions/runs/9001/jobs?per_page=100`, {
      body: { jobs: [{ id: 77, name: 'deploy', status: 'completed', conclusion: 'success' }] },
    });
    api.route('GET', `/repos/${SLUG}/actions/runs/9002/jobs?per_page=100`, {
      body: { jobs: [{ id: 78, name: 'sync', status: 'in_progress' }] },
    });
    const seen = api.requests.length;
    const { text, error } = await session.call('mcp__hub__ci_runs', { branch: 'release' });
    expect(error).toBe(false);
    expect(text).toContain('The 2 newest workflow runs on the branch');
    expect(text).toContain('(of 7)');
    expect(text).toContain('run 9001');
    expect(text).toContain('Deploy');
    expect(text).toContain('success, commit cccccccc');
    expect(text).toContain('job ');
    expect(text).toContain('(jobId 77)');
    expect(text).toContain('in_progress (jobId 78)');
    expect(api.requests.slice(seen).some((request) => request.path.includes('/pulls'))).toBe(false);
    expect((await session.call('mcp__hub__ci_runs', { branch: 'a..b' })).error).toBe(true);
  });
});

describe('workflow_dispatch', () => {
  const setApprovals = async (wait: boolean): Promise<void> => {
    const { default: Project } = await import('../database/models/Project');
    await Project.update(
      { gitApprovals: everyGitApproval(wait) },
      { where: { id: world.project } },
    );
  };
  const dispatchesOf = (): Array<{ method: string; path: string; body: unknown }> =>
    api.requests.filter((request) => request.path.endsWith('/dispatches'));

  // Bug caught (card #1689): the field text says at most 25 inputs; the cap is a refine the agent's
  // schema listing does not show, so dropping it would leave the text promising a limit no call meets.
  // Tier: Medium.
  test('refuses more than 25 inputs and takes exactly 25', () => {
    const { tools } = hubToolsToMeasure(['mcp__hub__workflow_dispatch'], {
      toolTimeoutMs: 600_000,
      waitMs: 597_000,
    });
    const schema = z.object(tools[0]?.inputSchema as z.ZodRawShape);
    const withInputs = (count: number) => ({
      workflow: 'deploy.yml',
      branch: 'main',
      reason: 'cap',
      inputs: Object.fromEntries(Array.from({ length: count }, (_, at) => [`input${at}`, 'v'])),
    });
    expect(schema.safeParse(withInputs(25)).success).toBe(true);
    expect(schema.safeParse(withInputs(26)).success).toBe(false);
  });

  // Bug caught (card #1561): a workflow run, which can be a production deploy, started without the
  // owner's say while the project's switch asks for it; a dispatch whose run is never read back; or
  // a read-back that follows every page of the workflow's older runs, up to 20 requests a look.
  // Tier: High (an action that deploys).
  test('waits for the owner while the switch is on, and when it is off starts the run and reads it back', async () => {
    const session = await caller();
    const olderRunsPath = `/repos/${SLUG}/actions/workflows/deploy.yml/runs?page=2`;
    api.route('GET', `/repos/${SLUG}/git/ref/heads/main`, {
      body: { object: { sha: 'e'.repeat(40) } },
    });
    api.route('POST', `/repos/${SLUG}/actions/workflows/deploy.yml/dispatches`, {});
    api.route(
      'GET',
      `/repos/${SLUG}/actions/workflows/deploy.yml/runs?event=workflow_dispatch&branch=main&per_page=10`,
      () => ({
        // GitHub says older runs follow on a page 2: the newest run is on page 1, so it is not read
        headers: { link: `<${GITHUB_API_ORIGIN}${olderRunsPath}>; rel="next"` },
        body: {
          workflow_runs: [
            {
              id: 5001,
              status: 'queued',
              created_at: new Date().toISOString(),
              html_url: 'https://github.com/x/runs/5001',
            },
          ],
        },
      }),
    );
    api.route('GET', olderRunsPath, { body: { workflow_runs: [] } });
    const before = dispatchesOf().length;
    await setApprovals(true);
    try {
      const asked = await session.call('mcp__hub__workflow_dispatch', {
        workflow: 'deploy.yml',
        branch: 'main',
        inputs: { env: 'prod' },
      });
      expect(asked.error).toBe(false);
      expect(asked.text).toContain('Submitted as git request');
      expect(dispatchesOf()).toHaveLength(before);

      await setApprovals(false);
      const done = await session.call('mcp__hub__workflow_dispatch', {
        workflow: 'deploy.yml',
        branch: 'main',
        inputs: { env: 'prod' },
      });
      expect(done.error).toBe(false);
      expect(done.text).toContain('Done at once');
      expect(done.text).toContain(
        'The newest run of that workflow on that branch since the dispatch is run 5001 (queued)',
      );
      const sent = dispatchesOf();
      expect(sent).toHaveLength(before + 1);
      expect(sent.at(-1)?.body).toEqual({ ref: 'main', inputs: { env: 'prod' } });
      expect(sent.at(-1)?.method).toBe('POST');
      expect(api.requests.some((request) => request.path === olderRunsPath)).toBe(false);

      const missing = await session.call('mcp__hub__workflow_dispatch', {
        workflow: 'deploy.yml',
        branch: 'no-such-branch',
      });
      expect(missing.error).toBe(true);
      expect(missing.text).toContain('is not on GitHub');
      expect(dispatchesOf()).toHaveLength(before + 1);
    } finally {
      await setApprovals(false);
    }
  });

  // Bug caught (card #1561, security round): the owner approving a start on a branch the agent
  // pushed a different workflow file to after asking, so a run the owner never saw starts with the
  // repository's secrets; or one approval starting a second run.
  // Tier: High (an action that deploys, behind the owner's approval).
  test('an approval is refused once the branch moved on, and starts the run only once', async () => {
    const session = await caller();
    const tipRoute = `/repos/${SLUG}/git/ref/heads/main`;
    api.route('GET', tipRoute, { body: { object: { sha: 'e'.repeat(40) } } });
    api.route('POST', `/repos/${SLUG}/actions/workflows/deploy.yml/dispatches`, {});
    api.route(
      'GET',
      `/repos/${SLUG}/actions/workflows/deploy.yml/runs?event=workflow_dispatch&branch=main&per_page=10`,
      // a run found on the first look, so the read-back makes none of its 1 second pauses
      () => ({ body: { workflow_runs: [{ id: 5002, created_at: new Date().toISOString() }] } }),
    );
    const changeOf = (text: string): number => Number(/git request (\d+)/.exec(text)?.[1]);
    const approve = async (id: number): Promise<number> =>
      (await h.api(world.user, 'POST', `/api/v1/library-changes/${id}/approve`)).status;
    await setApprovals(true);
    try {
      const asked = await session.call('mcp__hub__workflow_dispatch', {
        workflow: 'deploy.yml',
        branch: 'main',
      });
      expect(asked.text).toContain('Submitted as git request');
      const id = changeOf(asked.text);
      const before = dispatchesOf().length;

      api.route('GET', tipRoute, { body: { object: { sha: 'f'.repeat(40) } } });
      expect(await approve(id)).toBe(409);
      const detail = await h.api(world.user, 'GET', `/api/v1/library-changes/${id}`);
      expect(detail.json.status).toBe('pending');
      expect(String(detail.json.applyError)).toContain('has moved on from eeeeeee');
      expect(dispatchesOf()).toHaveLength(before);

      api.route('GET', tipRoute, { body: { object: { sha: 'e'.repeat(40) } } });
      expect(await approve(id)).toBe(200);
      expect(dispatchesOf()).toHaveLength(before + 1);
      expect(await approve(id)).not.toBe(200);
      expect(dispatchesOf()).toHaveLength(before + 1);
    } finally {
      await setApprovals(false);
    }
  });
});
