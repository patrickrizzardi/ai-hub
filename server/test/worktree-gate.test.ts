import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { GitChangeFields } from '../../shared/validation/LibraryChange';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { everyGitApproval, startHarness, TEST_GITHUB_TOKEN } from './harness';
import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import {
  manifestText,
  READY_CHECK,
  READY_CHECK_MAPPING,
  READY_MANIFEST,
  readyRepositoryFiles,
  routeRequiredChecks,
} from './readyProject';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

/*
 * The owner's gate on the git tools, and the rules that keep work from being thrown away, end to
 * end (worktrees/gated.ts, worktrees/lifecycle.ts, sessions/hubGit*.ts): each tool called through
 * the handler a run is served, bound to a real session, its git run on real repositories against a
 * real git smart HTTP server, GitHub's REST API a fake on a local port (fakeGithub.ts), approvals
 * through the owner's real Inbox route. Only the agent's turn is a stub.
 *
 * Every test makes its own project (its own repository on the git host and its own approval
 * switch), session and worktree, so no test leans on another's state.
 *
 * High tier throughout: what reaches GitHub and when (the owner's approval, retried approvals,
 * protected and default branches), what is removed (never unpushed work by itself), and whose rows
 * a request may name.
 */

// The runs a test holds open: a HOLD message keeps its run going until `end` is called, the way a
// run calling a tool stays open around the call; any other message's run ends at once.
const held = new Map<string, (cancelled: boolean) => void>();

const runner: typeof startTurn = (prompt, session) => {
  const text = typeof prompt === 'string' ? prompt : prompt.join('\n');
  const ended = Promise.withResolvers<boolean>();
  if (text.includes('HOLD')) held.set(session.id, ended.resolve);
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
  'mcp__hub__worktree_remove',
  'mcp__hub__git_status',
  'mcp__hub__git_commit',
  'mcp__hub__git_push',
  'mcp__hub__pr_create',
  'mcp__hub__pr_read',
  'mcp__hub__pr_checks',
  'mcp__hub__wait_for_checks',
  'mcp__hub__ci_logs',
  'mcp__hub__pr_comment',
  'mcp__hub__pr_update',
  'mcp__hub__pr_merge',
  'mcp__hub__pr_proof',
  'mcp__hub__ci_rerun_failed',
  'mcp__hub__issue_read',
  'mcp__hub__issue_list',
  'mcp__hub__issue_comment',
  'mcp__hub__issue_create',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

const OWNER = 'octo';

let h: Harness;
let host: GitHost;
let api: FakeGithub;

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ runner, githubApi: api.url, gitRemote: host.url });
});

afterAll(async () => {
  // held runs stay unresolved: ending them would push their session rows after the database closed;
  // the decision messages approvals start push theirs a moment after
  await Bun.sleep(50);
  await h.stop();
  await host.stop();
  await api.stop();
});

spyOn(console, 'warn').mockImplementation(() => undefined);

// The user every world belongs to, made by the first world rather than in beforeAll, whose 1
// second budget the harness already spends.
interface Owner {
  user: number;
  account: number;
}

let owner: Promise<Owner> | null = null;

const newOwner = async (): Promise<Owner> => {
  const user = await h.newUser();
  const account = await h.newAccount(user);
  await h.newGitToken(user);
  return { user, account };
};

interface Caller {
  sessionId: string;
  moves: Array<string>;
  call: (tool: Tool, input?: Record<string, unknown>) => Promise<{ text: string; error: boolean }>;
}

interface World {
  user: number;
  account: number;
  agent: number;
  project: number;
  name: string;
  slug: string;
  session: () => Promise<Caller>;
  mode: (mode: Mode) => Promise<void>;
}

type Mode = 'ask' | 'auto' | 'gated';

const approvalsOfMode = (mode: Mode): ReturnType<typeof everyGitApproval> => ({
  ...everyGitApproval(mode !== 'auto'),
  ...(mode === 'gated' ? { merge: 'gated' as const } : {}),
});

let worlds = 0;

// A project of its own, cloned from its own repository on the git host, with an agent holding the
// git tools; `mode` sets its switches, every one on ('ask') or off ('auto').
const world = async (mode: Mode, of?: Owner): Promise<World> => {
  owner ??= newOwner();
  const { user, account } = of ?? (await owner);
  worlds += 1;
  const name = `shop${worlds}`;
  const slug = `${OWNER}/${name}`;
  await host.repo(OWNER, name);
  api.route('GET', `/repos/${slug}`, {
    body: { default_branch: 'main', allow_squash_merge: true },
  });
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  const project = (
    await Project.create({
      userId: user,
      name,
      githubUrl: `https://github.com/${slug}`,
      workspacePath,
      gitApprovals: approvalsOfMode(mode),
    })
  ).id;
  const agent = await h.newAgent(user, { name: 'Coder', tools: [...TOOLS], projectIds: [project] });
  const self: World = {
    user,
    account,
    agent,
    project,
    name,
    slug,
    session: async () => caller(self),
    mode: async (next) => {
      await Project.update({ gitApprovals: approvalsOfMode(next) }, { where: { id: project } });
    },
  };
  return self;
};

/*
 * One project for the tests of a describe block, made by the first that asks: a world costs a git
 * repository and a few rows, and a test pays for its own worktree on top. Each test still has its
 * own session, branch and pull request numbers, sets the approval switch it needs, puts back any
 * project-wide route or row it changes, and counts GitHub's writes from where it started.
 */
const sharedWorld = (): ((mode: Mode) => Promise<World>) => {
  let made: Promise<World> | null = null;
  return async (mode) => {
    made ??= world(mode);
    const w = await made;
    await w.mode(mode);
    return w;
  };
};

// A session of the world's agent, its tools called the way the CLI calls them; `moves` is what the
// hub moved it with.
// An answer without the fence the hub wraps outside text in (sessions/hubGitContext.ts), so a
// test reads the words; the fence itself is tested in worktree-tools.test.ts.
const plain = (text: string): string =>
  text.replace(/^Text between ⟦[0-9a-f]{8}⟧ and .*\n/, '').replaceAll(/⟦\/?[0-9a-f]{8}⟧/g, '');

const caller = async (w: World): Promise<Caller> => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { hubToolLimits } = await import('../modules/claude/tools/settings');
  const { hubSettings } = await import('../modules/settings/hubSettings');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: w.account,
    userId: w.user,
    agentId: w.agent,
    projectId: w.project,
  });
  await storeConversationMarker(sessionId);
  const limits = hubToolLimits(await hubSettings());
  const moves: Array<string> = [];
  const ops = opsMadeElsewhere(
    { userId: w.user, sessionId, agentId: w.agent },
    limits,
    (text) => {
      moves.push(text);
    },
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    moves,
    call: async (tool, input = {}) => {
      const { runningTurn } = await import('../modules/sessions/turns');
      if (runningTurn(sessionId) === undefined) {
        const { dispatch } = await import('../modules/sessions/dispatch');
        await dispatch({
          userId: w.user,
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

// Ends the session's held run as a finished step and waits until the hub has let it go.
const endRun = async (sessionId: string): Promise<void> => {
  const { runningTurn } = await import('../modules/sessions/turns');
  const turn = runningTurn(sessionId);
  held.get(sessionId)?.(false);
  held.delete(sessionId);
  await turn?.done;
};

const rowOf = async (sessionId: string): Promise<import('../database/models/Worktree').default> => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const row = await Worktree.findOne({ where: { sessionId }, order: [['id', 'DESC']] });
  if (row === null) throw new Error('no worktree');
  return row;
};

const headOf = async (w: World, path: string): Promise<string> => {
  const { repoGit } = await import('../modules/git/repoGit');
  const { repoPath } = await import('../modules/worktrees/paths');
  const { head } = await repoGit.status(repoPath(w.project), path);
  if (head === null) throw new Error('no head');
  return head;
};

// A session with a worktree on `branch` and one commit in it; with `pushed`, that commit pushed
// under 'auto' and the world's switch set back to what it was.
// The hub reads the manifest at the base branch's tip; these tests stand in the latest pull
// request's own commit, which holds the manifest files, for it.
const baseTips = new Map<string, string>();

const routeChecks = (w: World, required?: Array<string>): void =>
  routeRequiredChecks(api, w.slug, required, { tip: () => baseTips.get(w.slug) ?? '' });

// GitHub shows a token without push access the branch and its tip, and no protection.
const routeUnshownProtection = (w: World): void => {
  api.route('GET', `/repos/${w.slug}/branches/main`, () => ({
    body: { commit: { sha: baseTips.get(w.slug) ?? '' } },
  }));
};

const withCommit = async (
  w: World,
  branch: string,
  { pushed = false, files }: { pushed?: boolean; files?: Record<string, string> } = {},
): Promise<{ session: Caller; path: string; sha: string }> => {
  const session = await w.session();
  const made = await session.call('mcp__hub__worktree_create', { branch });
  expect(made.text).toContain('Created your worktree');
  const { path } = await rowOf(session.sessionId);
  if (files === undefined) await commitFile(session, path, `${branch.replaceAll('/', '-')}.ts`);
  else await commitFiles(session, path, files);
  if (pushed) {
    const { default: Project } = await import('../database/models/Project');
    const before = (await Project.findByPk(w.project))?.gitApprovals ?? everyGitApproval(true);
    await w.mode('auto');
    expect((await session.call('mcp__hub__git_push')).text).toContain('Pushed commit');
    await Project.update({ gitApprovals: before }, { where: { id: w.project } });
  }
  const sha = await headOf(w, path);
  baseTips.set(w.slug, sha);
  return { session, path, sha };
};

const commitFiles = async (
  session: Caller,
  path: string,
  files: Record<string, string>,
): Promise<void> => {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(path, file, '..'), { recursive: true });
    await writeFile(join(path, file), text);
  }
  const done = await session.call('mcp__hub__git_commit', {
    message: `Add ${Object.keys(files).join(', ')}`,
    paths: Object.keys(files),
  });
  expect(done.error).toBe(false);
};

const commitFile = async (session: Caller, path: string, file: string): Promise<void> => {
  await writeFile(join(path, file), `export const at = ${Date.now()};\n`);
  const done = await session.call('mcp__hub__git_commit', {
    message: `Add ${file}`,
    paths: [file],
  });
  expect(done.error).toBe(false);
};

const requestOf = (text: string): number => {
  const id = Number(/Submitted as git request (\d+)/.exec(text)?.[1]);
  if (!Number.isInteger(id)) throw new Error(`not submitted: ${text}`);
  return id;
};

const approve = async (w: World, id: number): Promise<number> =>
  (await h.api(w.user, 'POST', `/api/v1/library-changes/${id}/approve`)).status;

const detailOf = async (
  w: World,
  id: number,
): Promise<{ status: string; applyError: string | null; proposed: Record<string, unknown> }> =>
  (await h.api(w.user, 'GET', `/api/v1/library-changes/${id}`)).json;

const apiCount = (method: string, path: string): number =>
  api.requests.filter((one) => one.method === method && one.path === path).length;

const pushesTo = (w: World): number =>
  host.requests.filter(
    ({ method, path }) => method === 'POST' && path === `/${OWNER}/${w.name}.git/git-receive-pack`,
  ).length;

// An open pull request of the branch at `sha`, recorded on the session's worktree.
const openPull = async (
  w: World,
  session: Caller,
  { number, branch, sha }: { number: number; branch: string; sha: string },
): Promise<void> => {
  api.route('GET', `/repos/${w.slug}/pulls/${number}`, {
    body: {
      number,
      state: 'open',
      title: 'Work',
      html_url: `https://github.com/${w.slug}/pull/${number}`,
      updated_at: '2026-12-24T10:00:00Z',
      head: { ref: branch, sha },
      base: { ref: 'main' },
    },
  });
  // GitHub reads the pull request as merged once the merge has gone through
  api.route('PUT', `/repos/${w.slug}/pulls/${number}/merge`, () => {
    api.route('GET', `/repos/${w.slug}/pulls/${number}`, {
      body: {
        number,
        state: 'closed',
        merged: true,
        title: 'Work',
        html_url: `https://github.com/${w.slug}/pull/${number}`,
        updated_at: '2026-12-24T10:00:00Z',
        head: { ref: branch, sha },
        base: { ref: 'main' },
      },
    });
    return { body: { merged: true } };
  });
  api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
    body: {
      check_runs: [
        {
          id: number,
          name: 'ci',
          app: { slug: 'github-actions' },
          status: 'completed',
          conclusion: 'success',
        },
      ],
    },
  });
  api.route('GET', `/repos/${w.slug}/commits/${sha}/status`, { body: { statuses: [] } });
  api.route('GET', `/repos/${w.slug}/actions/runs`, { body: { workflow_runs: [] } });
  routeChecks(w, []);
  await (await rowOf(session.sessionId)).update({ prNumber: number });
};

// wait_for_checks' own pauses (setTimeout called from hubGitCi.ts) end at once and move the clock
// on by what they would have waited; every other timer is left alone. Restored after.
const fastClock = (): { restore: () => void } => {
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, 'setTimeout').mockImplementation(((
    callback: () => void,
    ms?: number,
  ) => {
    if (!(new Error().stack ?? '').includes('hubGitCi')) return real(callback, ms);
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

/*
 * One gated tool in an 'ask' project: what it takes to ask for it, and how many times its write
 * reached GitHub (or, for a removal, the disk).
 */
interface Gated {
  tool: Tool;
  ask: (w: World) => Promise<{ session: Caller; input: Record<string, unknown>; path: string }>;
  writes: (w: World, path: string) => number;
}

const GATED: Array<[string, Gated]> = [
  [
    'git_push',
    {
      tool: 'mcp__hub__git_push',
      ask: async (w) => {
        const { session, path } = await withCommit(w, 'agent/push');
        return { session, input: {}, path };
      },
      writes: (w) => pushesTo(w),
    },
  ],
  [
    'pr_create',
    {
      tool: 'mcp__hub__pr_create',
      ask: async (w) => {
        const { session, path } = await withCommit(w, 'agent/pr', { pushed: true });
        api.route('POST', `/repos/${w.slug}/pulls`, () => {
          api.route('GET', `/repos/${w.slug}/pulls/9`, {
            body: { number: 9, state: 'open', head: { ref: 'agent/pr' }, base: { ref: 'main' } },
          });
          return { status: 201, body: { number: 9, html_url: 'p' } };
        });
        return { session, input: { title: 'Work', body: 'Adds it' }, path };
      },
      writes: (w) => apiCount('POST', `/repos/${w.slug}/pulls`),
    },
  ],
  [
    'pr_merge',
    {
      tool: 'mcp__hub__pr_merge',
      ask: async (w) => {
        const { session, path, sha } = await withCommit(w, 'agent/merge', { pushed: true });
        await openPull(w, session, { number: 4, branch: 'agent/merge', sha });
        return { session, input: { deleteBranch: false }, path };
      },
      writes: (w) => apiCount('PUT', `/repos/${w.slug}/pulls/4/merge`),
    },
  ],
  [
    'issue_create',
    {
      tool: 'mcp__hub__issue_create',
      ask: async (w) => {
        const session = await w.session();
        api.route('GET', `/repos/${w.slug}/issues`, { body: [] });
        // GitHub lists the issue once it is made, as a retry looks for it
        api.route('POST', `/repos/${w.slug}/issues`, (body) => {
          const { body: text } = body as { body: string };
          api.route('GET', `/repos/${w.slug}/issues`, {
            body: [{ number: 5, body: text, html_url: 'i' }],
          });
          return { status: 201, body: { number: 5, html_url: 'i' } };
        });
        return { session, input: { title: 'Flaky', body: 'It flakes.' }, path: '' };
      },
      writes: (w) => apiCount('POST', `/repos/${w.slug}/issues`),
    },
  ],
  [
    'worktree_remove with unsaved work',
    {
      tool: 'mcp__hub__worktree_remove',
      ask: async (w) => {
        const session = await w.session();
        await session.call('mcp__hub__worktree_create', { branch: 'agent/remove' });
        const { path } = await rowOf(session.sessionId);
        await writeFile(join(path, 'wip.txt'), 'wip\n');
        return { session, input: {}, path };
      },
      writes: (_w, path) => (existsSync(path) ? 0 : 1),
    },
  ],
];

describe("an 'ask' project's gated tools wait for the owner", () => {
  const shared = sharedWorld();
  // the project is made here, out of the first test's 1 second
  beforeAll(async () => {
    await shared('ask');
  });

  test.each(GATED)(
    'High: a gated action reaching GitHub or the disk before approval, an approval that does not run it, or a retried approval that runs it twice: %s, nothing until approved, then exactly once',
    async (_name, gated) => {
      const w = await shared('ask');
      const { session, input, path } = await gated.ask(w);
      const before = gated.writes(w, path);
      const asked = await session.call(gated.tool, input);
      const id = requestOf(asked.text);
      expect(gated.writes(w, path) - before).toBe(0);
      // the owner decides once the agent's run has ended: a removal is refused while it runs
      await endRun(session.sessionId);
      expect(await approve(w, id)).toBe(200);
      expect(gated.writes(w, path) - before).toBe(1);
      // a second approval is refused, and running the request again (an approval whose first
      // attempt landed but failed after) finds it done instead of writing again
      expect(await approve(w, id)).toBe(409);
      const { runGitAction } = await import('../modules/worktrees/gated');
      const { GitChangeFieldsSchema } = await import('../../shared/validation/LibraryChange');
      const v = await import('valibot');
      const fields = v.parse(GitChangeFieldsSchema, (await detailOf(w, id)).proposed);
      await runGitAction(w.user, fields);
      expect(gated.writes(w, path) - before).toBe(1);
    },
  );

  test.each([['git_push'], ['pr_merge']])(
    'High: an approval pushing or merging a commit the owner never saw, because the branch or the pull request moved on: %s approved after its commit moved on is refused and stays pending',
    async (which) => {
      const w = await shared('ask');
      const merge = which === 'pr_merge';
      const { session, path, sha } = await withCommit(w, `agent/moved-${which}`, {
        pushed: merge,
      });
      if (merge) await openPull(w, session, { number: 6, branch: `agent/moved-${which}`, sha });
      const pushed = pushesTo(w);
      const id = requestOf(
        (await session.call(merge ? 'mcp__hub__pr_merge' : 'mcp__hub__git_push')).text,
      );
      if (merge) {
        api.route('GET', `/repos/${w.slug}/pulls/6`, {
          body: {
            number: 6,
            state: 'open',
            head: { ref: `agent/moved-${which}`, sha: 'b'.repeat(40) },
            base: { ref: 'main' },
          },
        });
      } else {
        await commitFile(session, path, 'later.ts');
      }
      expect(await approve(w, id)).toBe(409);
      const detail = await detailOf(w, id);
      expect([detail.status, detail.applyError?.includes('moved on')]).toEqual(['pending', true]);
      expect(merge ? apiCount('PUT', `/repos/${w.slug}/pulls/6/merge`) : pushesTo(w) - pushed).toBe(
        0,
      );
    },
  );

  test('High: a GitHub refusal at approval time losing the request (decided, or its error dropped) instead of leaving it pending for a retry: a failed apply stays pending with its error, and a retry then succeeds', async () => {
    const w = await shared('ask');
    const { session } = await withCommit(w, 'agent/fail', { pushed: true });
    api.route('POST', `/repos/${w.slug}/pulls`, {
      status: 422,
      body: { message: 'Validation Failed', errors: [{ message: 'base is invalid' }] },
    });
    const id = requestOf(
      (await session.call('mcp__hub__pr_create', { title: 'T', body: '' })).text,
    );
    expect(await approve(w, id)).toBe(409);
    const detail = await detailOf(w, id);
    expect([detail.status, detail.applyError?.includes('base is invalid')]).toEqual([
      'pending',
      true,
    ]);
    api.route('POST', `/repos/${w.slug}/pulls`, { status: 201, body: { number: 3 } });
    expect(await approve(w, id)).toBe(200);
    expect((await rowOf(session.sessionId)).prNumber).toBe(3);
    const { sequelize } = await import('../database/models');
    const { QueryTypes } = await import('sequelize');
    const openers = await sequelize.query<{ sessionId: string }>(
      `SELECT "sessionId" FROM "sessionPulls" WHERE "projectId" = $1 AND "prNumber" = 3`,
      { bind: [w.project], type: QueryTypes.SELECT },
    );
    expect(openers.map((opener) => opener.sessionId)).toEqual([session.sessionId]);
  });

  test.each([
    ['protected', 'protected on GitHub'],
    ['default', "the repository's default branch"],
  ])(
    'High: a push approved, or made at once under auto mode, after its branch became the repository default or a protected one on GitHub: a push to a branch that became %s is refused at approval and at once',
    async (how, why) => {
      const w = await shared('ask');
      const branch = `agent/became-${how}`;
      const { session } = await withCommit(w, branch);
      const pushed = pushesTo(w);
      const id = requestOf((await session.call('mcp__hub__git_push')).text);
      if (how === 'protected') {
        api.route('GET', `/repos/${w.slug}/branches/${branch}`, { body: { protected: true } });
      } else {
        api.route('GET', `/repos/${w.slug}`, { body: { default_branch: branch } });
      }
      try {
        expect(await approve(w, id)).toBe(409);
        expect((await detailOf(w, id)).applyError).toContain(why);
        await w.mode('auto');
        const now = await session.call('mcp__hub__git_push');
        expect([now.error, now.text.includes(why), pushesTo(w) - pushed]).toEqual([true, true, 0]);
      } finally {
        api.route('GET', `/repos/${w.slug}`, {
          body: { default_branch: 'main', allow_squash_merge: true },
        });
      }
    },
  );

  test("High: pr_merge merging a pull request the worktree's recorded number points at, although that pull request is another branch's: pr_merge refuses a recorded pull request that is not its branch's", async () => {
    const w = await shared('auto');
    const { session, sha } = await withCommit(w, 'agent/mine', { pushed: true });
    await openPull(w, session, { number: 8, branch: 'someone-else', sha });
    const merged = await session.call('mcp__hub__pr_merge');
    expect([merged.error, merged.text.includes('has no pull request yet')]).toEqual([true, true]);
    expect(apiCount('PUT', `/repos/${w.slug}/pulls/8/merge`)).toBe(0);
  });

  test("High: a hub tool through which an agent decides on its own requests, bypassing the owner's Inbox route, by any module a tool handler can load importing the decision functions: no module a tool handler can load reaches the owner's decision functions", async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { dirname, relative, resolve } = await import('node:path');
    const server = resolve(import.meta.dir, '..');
    // where every tool a run is served comes from: the registry and the ops bound to the session
    const entries = [
      'modules/claude/tools/index.ts',
      'modules/sessions/hubOps.ts',
      'modules/sessions/hubOpsElsewhere.ts',
    ].map((path) => resolve(server, path));
    const target = (from: string, spec: string): string | null => {
      if (!spec.startsWith('.')) return null;
      const base = resolve(dirname(from), spec);
      return (
        [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find(
          (path) => /\.tsx?$/.test(path) && existsSync(path),
        ) ?? null
      );
    };
    const reached = new Set<string>();
    const queue = [...entries];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (reached.has(file)) continue;
      reached.add(file);
      const text = readFileSync(file, 'utf8');
      for (const [, spec = ''] of text.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
        const next = target(file, spec);
        if (next !== null) queue.push(next);
      }
    }
    const naming = [...reached]
      .filter((file) =>
        /\b(approveChange|rejectChange|approveAndTell|rejectAndTell)\b/.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => relative(server, file));
    // the walk got somewhere, and only the module that defines the decisions names them
    expect(reached.size).toBeGreaterThan(50);
    expect(naming).toEqual(['modules/library/changes.ts']);
  });

  test('High: a proposal saying it replaced an earlier request that the owner decided while the proposal transaction ran, so the agent believes a decided request is gone: a request decided while a new one is proposed is not reported replaced', async () => {
    const w = await shared('ask');
    const session = await w.session();
    const { proposeChange } = await import('../modules/library/changes');
    const { default: LibraryChange } = await import('../database/models/LibraryChange');
    const proposer = { userId: w.user, agentId: w.agent, sessionId: session.sessionId };
    // a git request is one of the kinds that replace the agent's earlier one (a rule folds into the
    // item's card instead)
    const request = (detail: string): GitChangeFields => ({
      name: `Open an issue ${w.project}`,
      action: 'issueCreate',
      project: `project ${w.project}`,
      projectId: w.project,
      worktreeId: null,
      branch: null,
      commit: null,
      base: null,
      title: 'An issue',
      content: detail,
      method: null,
      deleteBranch: null,
      prNumber: null,
      draft: null,
      labels: [],
      detail,
      sessionId: session.sessionId,
    });
    const first = await proposeChange(proposer, {
      kind: 'git',
      targetId: null,
      reason: 'first',
      fields: request('one'),
    });
    // the owner rejects the first request after the second proposal read it as its predecessor and
    // before that proposal replaces it: the database rejects it as the second request is inserted
    const { sequelize } = await import('../database/models');
    const trigger = `rejectFirstOnSecond${first.entry.id}`;
    await sequelize.query(
      `CREATE FUNCTION "${trigger}"() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         UPDATE "libraryChanges" SET "status" = 'rejected', "decidedAt" = now()
           WHERE "id" = ${first.entry.id} AND "status" = 'pending';
         RETURN NEW;
       END $$`,
    );
    await sequelize.query(
      `CREATE TRIGGER "${trigger}" BEFORE INSERT ON "libraryChanges"
         FOR EACH ROW WHEN (NEW."reason" = 'second') EXECUTE FUNCTION "${trigger}"()`,
    );
    try {
      const second = await proposeChange(proposer, {
        kind: 'git',
        targetId: null,
        reason: 'second',
        fields: request('two'),
      });
      expect(second.replaced).toEqual([]);
    } finally {
      await sequelize.query(`DROP TRIGGER "${trigger}" ON "libraryChanges"`);
      await sequelize.query(`DROP FUNCTION "${trigger}"()`);
    }
    const decided = await LibraryChange.findByPk(first.entry.id);
    expect([decided?.status, decided?.replacedById]).toEqual(['rejected', null]);
  });
});

describe('unpushed work is never thrown away by itself', () => {
  const shared = sharedWorld();
  // the project is made here, out of the first test's 1 second
  beforeAll(async () => {
    await shared('ask');
  });

  test('High: a merged pull request removing a worktree whose branch holds a commit that was never pushed: the reconcile pass holds a merged worktree with an unpushed commit', async () => {
    const w = await shared('ask');
    const { session, path } = await withCommit(w, 'agent/held');
    const row = await rowOf(session.sessionId);
    await row.update({ prNumber: 11 });
    api.route('GET', `/repos/${w.slug}/pulls/11`, {
      body: {
        number: 11,
        state: 'closed',
        merged: true,
        head: { ref: 'agent/held', sha: 'a'.repeat(40) },
        base: { ref: 'main' },
      },
    });
    await endRun(session.sessionId);
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    await reconcileWorktrees([row], { freshWithinMs: 0 });
    await row.reload();
    expect([row.status, row.attention?.includes('1 commit not pushed'), existsSync(path)]).toEqual([
      'needsAttention',
      true,
      true,
    ]);
  });

  test('High: worktree_remove deleting a worktree whose only unsaved work is a committed but unpushed commit, without asking the owner: worktree_remove of a worktree with an unpushed commit asks the owner', async () => {
    const w = await shared('ask');
    const { session, path } = await withCommit(w, 'agent/unpushed');
    const id = requestOf((await session.call('mcp__hub__worktree_remove')).text);
    const proposed = (await detailOf(w, id)).proposed;
    expect([
      existsSync(path),
      String(proposed['detail']).includes('1 commit not pushed'),
      typeof proposed['lossToken'],
    ]).toEqual([true, true, 'string']);
  });

  test("High: pr_merge's clean-up removing the worktree although a commit made after the pull request's head is in it and nowhere else: pr_merge keeps a worktree holding a commit the pull request lacks", async () => {
    const w = await shared('auto');
    const { session, path, sha } = await withCommit(w, 'agent/after', { pushed: true });
    await openPull(w, session, { number: 12, branch: 'agent/after', sha });
    await commitFile(session, path, 'after.ts');
    const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    // merged from inside the agent's own run: the clean-up waits for the run's end
    expect(merged.text).toContain('stays until this run ends');
    await endRun(session.sessionId);
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    await reconcileWorktrees([await rowOf(session.sessionId)], { freshWithinMs: 0 });
    const row = await rowOf(session.sessionId);
    expect([row.status, row.attention?.includes('1 commit not pushed'), existsSync(path)]).toEqual([
      'needsAttention',
      true,
      true,
    ]);
  });

  test("High: the reconcile pass finishing a crash-cut removal while the session's run is still working in the folder: a cut-short removal is not finished while its session has a run going", async () => {
    const w = await shared('ask');
    const session = await w.session();
    await session.call('mcp__hub__worktree_create', { branch: 'agent/busy' });
    const row = await rowOf(session.sessionId);
    await row.update({ removalReason: 'removed' });
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
      await reconcileWorktrees([row], { freshWithinMs: 0 });
    } finally {
      quiet.mockRestore();
    }
    await row.reload();
    expect([row.removedAt, existsSync(row.path)]).toEqual([null, true]);
  });

  test('High: a removal judging the worktree before it holds the project lock, so a change written while it waited for the lock is deleted: removeWorktree judges the worktree again once it holds the lock', async () => {
    const w = await shared('ask');
    const session = await w.session();
    await session.call('mcp__hub__worktree_create', { branch: 'agent/lock' });
    const row = await rowOf(session.sessionId);
    const { withProjectLock } = await import('../modules/worktrees/lock');
    const { assessLoss, removeWorktree } = await import('../modules/worktrees/lifecycle');
    const gate = Promise.withResolvers<void>();
    const holding = withProjectLock(w.project, async () => gate.promise);
    const removing = removeWorktree(row, 'removed').then(
      () => 'removed',
      (error: unknown) => String(error),
    );
    // as long as a judgement of the worktree takes: one made before the lock would be done now
    expect((await assessLoss(row)).lost).toBeNull();
    await writeFile(join(row.path, 'late.txt'), 'written while the removal waited\n');
    gate.resolve();
    await holding;
    expect(await removing).toContain('1 uncommitted change');
    expect(existsSync(row.path)).toBe(true);
  });
});

describe('whose rows a request may name, and how a worktree is made', () => {
  const shared = sharedWorld();
  // the project is made here, out of the first test's 1 second
  beforeAll(async () => {
    await shared('ask');
  });

  test.each([['project'], ['worktree']])(
    "High: one user's git request naming another user's %s accepted into the Inbox, where approving it would act with the first user's token: another user's %s in a git request is refused",
    async (which) => {
      const theirs = await shared('ask');
      const { session: theirSession } = await withCommit(theirs, `agent/theirs-${which}`);
      const theirRow = await rowOf(theirSession.sessionId);
      const mine = await world('ask', await newOwner());
      const me = await mine.session();
      const { requestFields } = await import('../modules/worktrees/gated');
      const { proposeChange } = await import('../modules/library/changes');
      const { gitProjectOf } = await import('../modules/worktrees/project');
      const project = await gitProjectOf(
        which === 'project' ? theirs.user : mine.user,
        which === 'project' ? theirs.project : mine.project,
      );
      const fields = requestFields(project, 'push', {
        name: 'Push',
        detail: 'Push',
        worktreeId: theirRow.id,
        branch: theirRow.branch,
        sessionId: me.sessionId,
      });
      const proposing = proposeChange(
        { userId: mine.user, agentId: mine.agent, sessionId: me.sessionId },
        { kind: 'git', targetId: null, reason: 'mine now', fields },
      );
      await expect(proposing).rejects.toThrow(
        which === 'project' ? 'no longer exists' : 'No such worktree',
      );
      const listed = await h.api(mine.user, 'GET', '/api/v1/library-changes');
      expect(listed.json).toEqual([]);
    },
  );

  test("High: the approve route deciding another user's request: another user cannot approve a user's git request", async () => {
    const w = await shared('ask');
    const { session } = await withCommit(w, 'agent/approve');
    const pushed = pushesTo(w);
    const id = requestOf((await session.call('mcp__hub__git_push')).text);
    const stranger = await h.newUser();
    expect((await h.api(stranger, 'POST', `/api/v1/library-changes/${id}/approve`)).status).toBe(
      404,
    );
    expect([(await detailOf(w, id)).status, pushesTo(w) - pushed]).toEqual(['pending', 0]);
  });

  test("High: a branch another session's live worktree holds, or a second worktree for one session made by two calls at once, answered with the database's raw constraint error or made at all: a branch already held, or a second worktree at once, gets a plain refusal", async () => {
    const w = await shared('ask');
    const first = await w.session();
    await first.call('mcp__hub__worktree_create', { branch: 'agent/held-branch' });
    const second = await w.session();
    const taken = await second.call('mcp__hub__worktree_create', { branch: 'agent/held-branch' });
    expect([taken.error, taken.text.includes("another session's worktree")]).toEqual([true, true]);
    const [one, two] = await Promise.all([
      second.call('mcp__hub__worktree_create', { branch: 'agent/race-one' }),
      second.call('mcp__hub__worktree_create', { branch: 'agent/race-two' }),
    ]);
    const answers = [one, two].sort((a, b) => Number(a.error) - Number(b.error));
    expect(answers.map(({ error }) => error)).toEqual([false, true]);
    expect(answers[1]?.text).toMatch(/already has a worktree|got one meanwhile/);
    expect(answers[1]?.text).not.toMatch(/constraint|unique|Validation error/i);
  });

  test('High: a worktree on a branch already on GitHub recorded as never pushed, so its removal and its pull request are judged against nothing: a worktree on a branch GitHub already has records its tip as pushed', async () => {
    const w = await shared('ask');
    const bare = join(host.root, OWNER, `${w.name}.git`);
    await git(bare, ['branch', 'agent/existing', 'main']);
    const tip = await host.tip(OWNER, w.name, 'agent/existing');
    const session = await w.session();
    const made = await session.call('mcp__hub__worktree_create', { branch: 'agent/existing' });
    expect(made.text).toContain('already existed on GitHub');
    expect((await rowOf(session.sessionId)).pushedSha).toBe(tip);
  });

  test('High: a create whose git failed part way leaving its folder, its local branch or a live row behind: a create that fails part way cleans up and closes its row', async () => {
    const w = await shared('ask');
    const { repoGit } = await import('../modules/git/repoGit');
    const { refuseUpdates } = await import('./refuseWrites');
    // a branch GitHub has: the create records its tip on the row after git has made the worktree,
    // and the database refuses that write
    const bare = join(host.root, OWNER, `${w.name}.git`);
    await git(bare, ['branch', 'agent/broken', 'main']);
    const allowWrites = await refuseUpdates({
      name: `refuseTipOf${w.project}`,
      table: 'worktrees',
      when: `OLD."pushedSha" IS DISTINCT FROM NEW."pushedSha"`,
      message: 'the disk filled up',
    });
    const session = await w.session();
    // the unexpected error is logged on purpose
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const made = await session.call('mcp__hub__worktree_create', { branch: 'agent/broken' });
      expect(made.error).toBe(true);
    } finally {
      quiet.mockRestore();
      await allowWrites();
    }
    const row = await rowOf(session.sessionId);
    const { repoPath } = await import('../modules/worktrees/paths');
    expect([
      row.status,
      existsSync(row.path),
      await repoGit.tipOf(repoPath(w.project), 'refs/heads/agent/broken'),
    ]).toEqual(['removed', false, null]);
  });
});

describe("the direct GitHub tools stay in the session's own project", () => {
  const shared = sharedWorld();
  // the project is made here, out of the first test's 1 second
  beforeAll(async () => {
    await shared('ask');
  });

  test.each([
    [
      'the reads',
      14,
      [
        ['mcp__hub__pr_read', {}],
        ['mcp__hub__pr_checks', {}],
        ['mcp__hub__wait_for_checks', {}],
        ['mcp__hub__ci_logs', { jobId: 15 }],
        ['mcp__hub__issue_read', { number: 2 }],
        ['mcp__hub__issue_list', {}],
        ['mcp__hub__ci_rerun_failed', { runId: 1 }],
      ],
      [] as Array<string>,
    ],
    [
      'the writes',
      17,
      [
        ['mcp__hub__pr_comment', { number: 17, body: 'hi' }],
        ['mcp__hub__pr_update', { title: 'New', number: 99 }],
        ['mcp__hub__pr_create', { title: 'Again', body: '' }],
        ['mcp__hub__issue_comment', { number: 2, body: 'hi' }],
        ['mcp__hub__issue_create', { title: 'Mine', body: '' }],
        // last: it merges the pull request
        ['mcp__hub__pr_merge', { deleteBranch: false }],
      ],
      ['PATCH /pulls/17', 'PUT /pulls/17/merge', 'POST /issues/17/comments', 'POST /issues'],
    ],
  ] as Array<[string, number, Array<[Tool, Record<string, unknown>]>, Array<string>]>)(
    'High: a tool sending a request to a repository, issue or pull request the agent named through an argument the tool does not declare (remote writes): arguments naming another repository are ignored by %s',
    async (which, number, calls, writes) => {
      const w = await shared('auto');
      const branch = `agent/own-${which.replace('the ', '')}`;
      const { session, sha } = await withCommit(w, branch, { pushed: true });
      await openPull(w, session, { number, branch, sha });
      api.route('POST', `/repos/${w.slug}/issues/${number}/comments`, { status: 201, body: {} });
      api.route('POST', `/repos/${w.slug}/issues/2/comments`, { status: 201, body: {} });
      api.route('PATCH', `/repos/${w.slug}/pulls/${number}`, { body: { number } });
      api.route('GET', `/repos/${w.slug}/issues/2`, { body: { number: 2, title: 'Bug' } });
      api.route('GET', `/repos/${w.slug}/issues/2/comments`, { body: [] });
      api.route('GET', `/repos/${w.slug}/issues`, { body: [] });
      api.route('GET', `/repos/${w.slug}/actions/runs`, { body: { workflow_runs: [] } });
      api.route('GET', `/repos/${w.slug}/pulls/${number}/reviews`, { body: [] });
      api.route('GET', `/repos/${w.slug}/issues/${number}/comments`, { body: [] });
      api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
        body: {
          check_runs: [
            {
              id: 15,
              name: 'test',
              status: 'completed',
              conclusion: 'success',
              app: { slug: 'x' },
            },
          ],
        },
      });
      api.route('GET', `/repos/${w.slug}/commits/${sha}/status`, { body: { statuses: [] } });
      api.route('GET', `/repos/${w.slug}/actions/jobs/15`, {
        body: { id: 15, name: 'test', head_sha: sha, steps: [] },
      });
      api.route('GET', `/repos/${w.slug}/actions/jobs/15/logs`, { body: 'all good\n' });
      api.route('GET', '/search/issues', { body: { items: [] } });
      api.route('POST', `/repos/${w.slug}/issues`, { status: 201, body: { number: 16 } });
      const foreign = {
        repo: 'evil/other',
        owner: 'evil',
        slug: 'evil/other',
        url: 'https://github.com/evil/other/pull/1',
      };
      const before = api.requests.length;
      const clock = fastClock();
      try {
        for (const [tool, input] of calls) {
          const answer = await session.call(tool, { ...input, ...foreign });
          expect([tool, answer.error, answer.error ? answer.text : '']).toEqual([tool, false, '']);
        }
      } finally {
        clock.restore();
      }
      const sent = api.requests.slice(before).map(({ method, path }) => `${method} ${path}`);
      // the repository's own address, or GitHub's issue search, which names the repository
      const repo = `/repos/${w.slug}`;
      const own = (line: string): boolean =>
        [`${repo}/`, `${repo}?`].some((start) => line.includes(` ${start}`)) ||
        line.endsWith(` ${repo}`) ||
        (line.includes(' /search/issues?') &&
          decodeURIComponent(line).includes(`repo:${w.slug} `) &&
          !line.includes('evil'));
      expect(sent.filter((line) => !own(line))).toEqual([]);
      for (const write of writes) {
        const [method, path] = write.split(' ');
        expect(sent).toContain(`${method} ${repo}${path}`);
      }
    },
  );

  test('High: a git tool unticked on the agent still working for a run that was served it: a git tool taken off the agent refuses its next call', async () => {
    const w = await shared('ask');
    const session = await w.session();
    await session.call('mcp__hub__worktree_create', { branch: 'agent/revoked' });
    const { path } = await rowOf(session.sessionId);
    const before = await headOf(w, path);
    const { default: Agent } = await import('../database/models/Agent');
    await Agent.update(
      { tools: TOOLS.filter((name) => name !== 'mcp__hub__git_commit') },
      { where: { id: w.agent } },
    );
    try {
      await writeFile(join(path, 'x.ts'), 'x\n');
      const refused = await session.call('mcp__hub__git_commit', {
        message: 'X',
        paths: ['x.ts'],
      });
      expect([refused.error, await headOf(w, path)]).toEqual([true, before]);
    } finally {
      await Agent.update({ tools: [...TOOLS] }, { where: { id: w.agent } });
    }
  });

  test("Medium: issue_list stopping at GitHub's first page when pull requests fill it, so it shows fewer issues than asked for while more exist: issue_list pages past pull requests until it has the issues asked for", async () => {
    // a project of its own: the pages it routes would answer the other tests' issue lists
    const w = await world('ask');
    const session = await w.session();
    const page = (from: number, count: number, pulls: number): Array<object> =>
      Array.from({ length: count }, (_, n) => ({
        number: from + n,
        title: `item ${from + n}`,
        state: 'open',
        ...(n < pulls ? { pull_request: {} } : {}),
      }));
    api.route('GET', `/repos/${w.slug}/issues?state=open&per_page=100&page=1`, {
      body: page(1, 100, 70),
    });
    api.route('GET', `/repos/${w.slug}/issues?state=open&per_page=100&page=2`, {
      body: page(101, 40, 0),
    });
    const listed = await session.call('mcp__hub__issue_list', { limit: 50 });
    expect(listed.text).toContain('50 open issues');
    expect(listed.text).toContain('#120 open item 120');
    expect(listed.text).not.toContain('#121 ');
  });

  test('Medium: a label with a comma sent to GitHub, whose filter splits it into two labels and lists the wrong issues: issue_list refuses a label with a comma without asking GitHub', async () => {
    const w = await shared('ask');
    const session = await w.session();
    const before = api.requests.length;
    const listed = await session.call('mcp__hub__issue_list', { labels: ['bug,ui'] });
    expect([listed.error, listed.text.includes('comma'), api.requests.length]).toEqual([
      true,
      true,
      before,
    ]);
  });

  test('Medium: a session the owner stopped right after it made its worktree restarted by the hub move into the worktree: the move after worktree_create does not restart a session that was stopped', async () => {
    const w = await shared('ask');
    const session = await w.session();
    const { runningTurn } = await import('../modules/sessions/turns');
    await session.call('mcp__hub__worktree_create', { branch: 'agent/stopped' });
    // the owner's stop lands before the hub's move, which waits for the tool's answer
    const turn = runningTurn(session.sessionId);
    turn?.cancel();
    await turn?.done;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
    expect(session.moves).toEqual([]);
  });
});

describe("a 'never ask' project's pr_merge still checks CI before it merges", () => {
  const shared = sharedWorld();

  const checkRun = (name: string, status: string, conclusion: string | null): object => ({
    id: name.length,
    name,
    app: { slug: 'github-actions' },
    status,
    conclusion,
  });

  const neverPull = async (
    number: number,
    checks: Array<object>,
    required: Array<string>,
    manifest: boolean = false,
    front: { map: string; changed: Array<string> } = { map: '[]', changed: [] },
  ): Promise<{ w: World; session: Caller }> => {
    const w = await shared('auto');
    const branch = `agent/never-${number}`;
    const { session, sha } = await withCommit(w, branch, {
      pushed: true,
      ...(manifest ? { files: { ...readyRepositoryFiles(), 'feature-map.json': front.map } } : {}),
    });
    await openPull(w, session, { number, branch, sha });
    api.route('GET', `/repos/${w.slug}/pulls/${number}/files`, {
      body: front.changed.map((filename) => ({ filename, status: 'modified' })),
    });
    api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
      body: { check_runs: checks },
    });
    routeChecks(w, required);
    return { w, session };
  };

  const merges = (w: World, number: number): number =>
    apiCount('PUT', `/repos/${w.slug}/pulls/${number}/merge`);

  test.each([
    ['a failing check', 71, [checkRun('ci', 'completed', 'failure')], ['ci'], ['ci', 'root cause']],
    [
      'a failing check that is not required',
      72,
      [checkRun('ci', 'completed', 'success'), checkRun('lint', 'completed', 'failure')],
      ['ci'],
      ['lint', 'root cause'],
    ],
    [
      'a check still running',
      73,
      [checkRun('ci', 'completed', 'success'), checkRun('slow', 'in_progress', null)],
      ['ci'],
      ['slow', 'wait_for_checks'],
    ],
    [
      'a required check that never reported',
      74,
      [checkRun('ci', 'completed', 'success')],
      ['ci', 'e2e'],
      ['e2e', 'did not report'],
    ],
    ['no check at all', 75, [], [], ['No CI check has passed']],
  ] as Array<[string, number, Array<object>, Array<string>, Array<string>]>)(
    "High: pr_merge in a 'never ask' project merging over %s, or asking the owner about it",
    async (_name, number, checks, required, mentions) => {
      const { w, session } = await neverPull(number, checks, required);
      const refused = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain('Merge refused');
      expect(refused.text).toContain('is not asked about this merge');
      for (const mention of mentions) expect(refused.text).toContain(mention);
      expect(refused.text).not.toContain('Submitted as git request');
      expect(merges(w, number)).toBe(0);
    },
  );

  test.each([
    ['missing', [checkRun('lint', 'completed', 'success')], 'did not pass'],
    [
      'skipped',
      [checkRun('lint', 'completed', 'success'), checkRun('ci', 'completed', 'skipped')],
      'did not pass',
    ],
  ] as Array<[string, Array<object>, string]>)(
    "High: pr_merge in a 'never ask' project with no branch protection merging while the manifest's check is %s on the head",
    async (name, checks, mention) => {
      const number = name === 'missing' ? 78 : 79;
      const { w, session } = await neverPull(number, checks, [], true);
      routeUnshownProtection(w);
      const refused = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain('verification.json names, ci');
      expect(refused.text).toContain(mention);
      expect(merges(w, number)).toBe(0);
    },
  );

  test("High: pr_merge in a 'never ask' project refusing to merge because branch protection could not be read, when its manifest check is green", async () => {
    const { w, session } = await neverPull(76, [checkRun('ci', 'completed', 'success')], [], true);
    routeUnshownProtection(w);
    const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    expect([merged.error, merged.text.includes('Done at once'), merges(w, 76)]).toEqual([
      false,
      true,
      1,
    ]);
  });

  const finishDrive = async (w: World, number: number, sha: string, route: string) => {
    const {
      appendRoute,
      finishDrive: finish,
      insertOpenDrive,
    } = await import('../modules/browserDriver/driveLog');
    const driveId = await insertOpenDrive({
      userId: w.user,
      sessionId: null,
      projectId: w.project,
      prNumber: number,
      prHeadSha: sha,
      kind: 'script',
    });
    await appendRoute(driveId, { route, at: new Date().toISOString() });
    await finish(driveId, { status: 'finished', endReason: 'done', artifactId: null });
    return driveId;
  };

  const CART_MAP = JSON.stringify([
    { id: 'cart', title: 'Cart', routes: ['/cart', '/cart/:id'], paths: ['client/src/cart/**'] },
  ]);

  test('High: pr_proof answering differently from the merge gate, or not showing a drive that has just finished', async () => {
    const { w, session } = await neverPull(81, [checkRun('ci', 'completed', 'success')], [], true, {
      map: CART_MAP,
      changed: ['client/src/cart/Cart.vue', 'client/src/cart/Totals.vue'],
    });
    routeUnshownProtection(w);
    const held = await session.call('mcp__hub__pr_proof', {});
    expect(held.error).toBe(false);
    expect(held.text).toContain('HELD: 1 touched feature was not driven');
    expect(held.text).toContain('cart');
    expect(held.text).toContain('/cart, ');
    expect(held.text).toContain('client/src/cart/Cart.vue');
    expect(held.text).toContain('client/src/cart/Totals.vue');
    const refused = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain(
      'undriven paths: client/src/cart/Cart.vue, client/src/cart/Totals.vue',
    );

    const sha = held.text.match(/at head ([0-9a-f]{40})/u)?.[1] ?? '';
    const driveId = await finishDrive(w, 81, sha, '/cart/7');
    const clear = await session.call('mcp__hub__pr_proof', {});
    expect(clear.text).toContain('CLEAR: every touched feature was driven at this head.');
    expect(clear.text).toContain(`driven by drive ${driveId}`);
    expect(clear.text).not.toContain('UNDRIVEN');
    const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    expect(merged.error).toBe(false);
    expect(merges(w, 81)).toBe(1);
  });

  const driveWithNoPull = async (w: World, sha: string, route: string): Promise<string> => {
    const {
      appendRoute,
      finishDrive: finish,
      insertOpenDrive,
    } = await import('../modules/browserDriver/driveLog');
    const driveId = await insertOpenDrive({
      userId: w.user,
      sessionId: null,
      projectId: w.project,
      prNumber: null,
      prHeadSha: sha,
      kind: 'script',
    });
    await appendRoute(driveId, { route, at: new Date().toISOString() });
    await finish(driveId, { status: 'finished', endReason: 'done', artifactId: null });
    return driveId;
  };

  test('High: a drive made at the head before any pull request existed leaving pr_proof and the merge gate HELD, or pr_update readyForReview going out with no word that the proof is held', async () => {
    const { w, session } = await neverPull(87, [checkRun('ci', 'completed', 'success')], [], true, {
      map: CART_MAP,
      changed: ['client/src/cart/Cart.vue'],
    });
    routeUnshownProtection(w);
    const held = await session.call('mcp__hub__pr_update', { readyForReview: true });
    expect(held.error).toBe(false);
    expect(held.text).toContain('front-end proof is HELD');
    expect(held.text).toContain('cart');
    const sha = (await session.call('mcp__hub__pr_proof', {})).text.match(
      /at head ([0-9a-f]{40})/u,
    )?.[1];
    const driveId = await driveWithNoPull(w, sha ?? '', '/cart');
    const clear = await session.call('mcp__hub__pr_proof', {});
    expect(clear.text).toContain('CLEAR: every touched feature was driven at this head.');
    expect(clear.text).toContain(`driven by drive ${driveId}`);
    const quiet = await session.call('mcp__hub__pr_update', { readyForReview: true });
    expect(quiet.text).not.toContain('HELD');
    expect((await session.call('mcp__hub__pr_merge', { deleteBranch: false })).error).toBe(false);
  });

  test("High: a drive recording a head other than the commit its worktree is on, or a pull request that is not its branch's open one; and a drive from a worktree recording no commit", async () => {
    const { w, session } = await neverPull(88, [checkRun('ci', 'completed', 'success')], [], true);
    const { pullRequestOfDrive } = await import('../modules/sessions/driveCommit');
    const { default: Session } = await import('../database/models/Session');
    const tip = await headOf(w, (await rowOf(session.sessionId)).path);
    expect(await pullRequestOfDrive(w.user, session.sessionId, {})).toEqual({
      prHeadSha: tip,
      prNumber: 88,
    });
    expect(
      await pullRequestOfDrive(w.user, session.sessionId, {
        prNumber: 88,
        prHeadSha: tip.slice(0, 9),
      }),
    ).toEqual({ prHeadSha: tip, prNumber: 88 });
    await expect(
      pullRequestOfDrive(w.user, session.sessionId, { prHeadSha: 'f'.repeat(40) }),
    ).rejects.toThrow('is not the commit your worktree is on');
    await expect(pullRequestOfDrive(w.user, session.sessionId, { prNumber: 999 })).rejects.toThrow(
      "is not the open pull request of your worktree's branch",
    );

    const bare = crypto.randomUUID();
    await Session.create({
      id: bare,
      accountId: w.account,
      userId: w.user,
      agentId: w.agent,
      projectId: w.project,
    });
    expect(await pullRequestOfDrive(w.user, bare, { prNumber: 5 })).toEqual({ prNumber: 5 });
  });

  test.each([
    ['always', 84, 'Merge setting: Always ask me. Every merge of this pull request waits for'],
    [
      'gated',
      85,
      'Merge setting: Ask only for one-way doors. A merge the hub judges a two-way door',
    ],
    ['never', 86, 'Merge setting: Never ask me. The hub merges this pull request without asking'],
  ] as const)(
    "High: pr_read and pr_proof not stating a '%s' project's merge setting, or the wrong one",
    async (merge, number, line) => {
      const { w, session } = await neverPull(number, [checkRun('ci', 'completed', 'success')], []);
      const { default: Project } = await import('../database/models/Project');
      await Project.update(
        { gitApprovals: { ...approvalsOfMode('auto'), merge } },
        { where: { id: w.project } },
      );
      api.route('GET', `/repos/${w.slug}/pulls/${number}/reviews`, { body: [] });
      api.route('GET', `/repos/${w.slug}/issues/${number}/comments`, { body: [] });
      try {
        const read = await session.call('mcp__hub__pr_read', {});
        const proof = await session.call('mcp__hub__pr_proof', {});
        expect(read.text).toContain(line);
        expect(proof.text).toContain(line);
        expect(read.text.match(/Merge setting: /gu)).toHaveLength(1);
      } finally {
        await Project.update(
          { gitApprovals: approvalsOfMode('auto') },
          { where: { id: w.project } },
        );
      }
    },
  );

  test('High: pr_proof capping its list of touched entries, or failing on a server-only pull request', async () => {
    const many = Array.from({ length: 14 }, (_, index) => ({
      id: `page-${index}`,
      title: `Page ${index}`,
      routes: [`/page-${index}`],
      paths: [`client/src/page-${index}/**`],
    }));
    const { session } = await neverPull(82, [checkRun('ci', 'completed', 'success')], [], true, {
      map: JSON.stringify(many),
      changed: [
        ...many.map((entry) => `client/src/${entry.id}/View.vue`),
        'server/database/migrations/201-y.ts',
      ],
    });
    const wide = await session.call('mcp__hub__pr_proof', {});
    expect(wide.text).toContain('Touched feature-map entries: 14 (0 driven, 14 undriven)');
    expect(many.every((entry) => wide.text.includes(`client/src/${entry.id}/View.vue`))).toBe(true);

    const server = await neverPull(83, [checkRun('ci', 'completed', 'success')], [], true, {
      map: CART_MAP,
      changed: ['server/cart/total.ts'],
    });
    const clear = await server.session.call('mcp__hub__pr_proof', {});
    expect(clear.error).toBe(false);
    expect(clear.text).toContain('CLEAR: every touched feature was driven at this head.');
    expect(clear.text).toContain('Touched feature-map entries: 0 (0 driven, 0 undriven)');
  });

  test.each([
    [
      'cancelled then passed',
      184,
      [
        { ...checkRun('ci', 'completed', 'cancelled'), id: 1 },
        { ...checkRun('ci', 'completed', 'success'), id: 2 },
      ],
      true,
    ],
    [
      'passed then failed',
      185,
      [
        { ...checkRun('ci', 'completed', 'success'), id: 1 },
        { ...checkRun('ci', 'completed', 'failure'), id: 2 },
      ],
      false,
    ],
    [
      'cancelled with no later run',
      186,
      [{ ...checkRun('ci', 'completed', 'cancelled'), id: 1 }],
      false,
    ],
  ] as Array<[string, number, Array<object>, boolean]>)(
    'High: pr_merge in a never-ask project judging a check by an older run of it on the same head (%s, PR #340 held by its cancelled run)',
    async (_name, number, checks, merged) => {
      const { w, session } = await neverPull(number, checks, ['ci']);
      const answer = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(answer.error).toBe(!merged);
      expect(merges(w, number)).toBe(merged ? 1 : 0);
    },
  );

  test('High: pr_merge in a never-ask project not merging at once when every check passed', async () => {
    const { w, session } = await neverPull(77, [checkRun('ci', 'completed', 'success')], ['ci']);
    const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    expect(merged.error).toBe(false);
    expect(merged.text).toContain('Done at once');
    expect(merges(w, 77)).toBe(1);
  });
});

describe("a 'gated' project's pr_merge: the hub's gate decides who approves", () => {
  const shared = sharedWorld();

  const NO_UI_MANIFEST = manifestText(
    Object.fromEntries(
      VERIFICATION_CATEGORIES.map((category) => [
        category.id,
        category.group === 'webUi' ? { na: 'a library with no web UI' } : READY_CHECK_MAPPING,
      ]),
    ),
  );
  const FEATURE_MAP = JSON.stringify([
    { id: 'cart', title: 'Cart', routes: ['/cart'], paths: ['client/src/cart/**'] },
  ]);

  const routeCiGreen = (w: World, sha: string): void => {
    api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
      body: {
        check_runs: [
          {
            id: 1,
            name: READY_CHECK,
            app: { slug: 'github-actions' },
            status: 'completed',
            conclusion: 'success',
          },
        ],
      },
    });
    api.route('GET', `/repos/${w.slug}/commits/${sha}/status`, { body: { statuses: [] } });
    api.route('GET', `/repos/${w.slug}/actions/runs`, { body: { workflow_runs: [] } });
  };

  const pushedPull = async (
    w: World,
    number: number,
    { manifest, map, changed }: { manifest: string; map?: string; changed: Array<string> },
  ): Promise<{ session: Caller; path: string; sha: string; branch: string }> => {
    const branch = `agent/gate-${number}`;
    const files: Record<string, string> = {
      ...readyRepositoryFiles(manifest),
      ...(map === undefined ? {} : { 'feature-map.json': map }),
      [`gate-${number}.txt`]: `work ${number}\n`,
    };
    const made = await withCommit(w, branch, { pushed: true, files });
    await openPull(w, made.session, { number, branch, sha: made.sha });
    api.route('GET', `/repos/${w.slug}/pulls/${number}/files`, {
      body: changed.map((filename) => ({ filename, status: 'modified' })),
    });
    routeCiGreen(w, made.sha);
    routeChecks(w);
    return { ...made, branch };
  };

  const mergesOf = (w: World, number: number): number =>
    apiCount('PUT', `/repos/${w.slug}/pulls/${number}/merge`);

  const verdictOf = async (
    w: World,
    number: number,
  ): Promise<{ verdict: string; headSha: string }> =>
    (await h.api(w.user, 'GET', `/api/v1/projects/${w.project}/pulls/${number}/door-verdict`)).json;

  const readinessCards = async (w: World): Promise<Array<string>> =>
    ((await h.api(w.user, 'GET', '/api/v1/board/waiting')).json as Array<{ title: string }>)
      .map((task) => task.title)
      .filter((title) => title.startsWith(`Get ${w.name} ready for auto-merge:`));

  const pendingFor = async (w: World): Promise<Array<{ id: number; targetName: string }>> =>
    (
      (await h.api(w.user, 'GET', '/api/v1/library-changes?status=pending')).json as Array<{
        id: number;
        kind: string;
        targetName: string;
      }>
    ).filter((entry) => entry.kind === 'git' && entry.targetName.includes(`in ${w.slug}`));

  interface HubPull {
    number: number;
    sha: string;
    branch: string;
    draft?: boolean;
  }

  const routeOpen = (w: World, pulls: Array<HubPull>): void => {
    api.route('GET', `/repos/${w.slug}/pulls`, () => ({
      body: pulls
        .filter((pull) => mergesOf(w, pull.number) === 0)
        .map((pull) => ({
          number: pull.number,
          state: 'open',
          draft: pull.draft === true,
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
          updated_at: '2026-12-11T10:00:00Z',
          labels: [],
          head: { sha: pull.sha, ref: pull.branch, repo: { full_name: w.slug } },
          base: { ref: 'main' },
        })),
    }));
    for (const pull of pulls) {
      api.route(
        'GET',
        `/repos/${w.slug}/pulls?state=all&per_page=100&head=${encodeURIComponent(`${OWNER}:${pull.branch}`)}`,
        { body: [] },
      );
    }
  };

  const hubPull = async (
    w: World,
    number: number,
    changed: Array<string>,
    proof?: { manifest: string },
  ): Promise<HubPull & { session: Caller; path: string }> => {
    const made = await pushedPull(w, number, {
      manifest: proof?.manifest ?? NO_UI_MANIFEST,
      ...(proof === undefined ? {} : { map: FEATURE_MAP }),
      changed,
    });
    const { recordSessionPull } = await import('../modules/sessionPulls/store');
    await recordSessionPull({
      userId: w.user,
      projectId: w.project,
      prNumber: number,
      sessionId: made.session.sessionId,
    });
    return { number, sha: made.sha, branch: made.branch, session: made.session, path: made.path };
  };

  test('High: a two-way pull request waiting for the owner although judged fine, or a no-web-UI project refused for no feature map; a would-auto-merge pull request merges with no approval', async () => {
    const w = await shared('gated');
    const { session } = await pushedPull(w, 61, {
      manifest: NO_UI_MANIFEST,
      changed: ['src/lib.rs'],
    });
    const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    expect(merged.text).toContain('Done at once');
    expect(merged.text).toContain('wouldAutoMerge');
    expect(merged.text).not.toContain('Submitted as git request');
    expect(mergesOf(w, 61)).toBe(1);
    expect((await verdictOf(w, 61)).verdict).toBe('wouldAutoMerge');
  });

  test('High: a migration merging without the owner because the rest is green, or an approval not then merging it', async () => {
    const w = await shared('gated');
    const { session } = await pushedPull(w, 62, {
      manifest: NO_UI_MANIFEST,
      changed: ['db/migrations/20261210_add_orders.sql'],
    });
    const asked = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    const id = requestOf(asked.text);
    expect(asked.text).toContain('auto-merge gate did not apply');
    expect(mergesOf(w, 62)).toBe(0);
    await endRun(session.sessionId);
    expect(await approve(w, id)).toBe(200);
    expect(mergesOf(w, 62)).toBe(1);
    expect((await verdictOf(w, 62)).verdict).toBe('needsChief');
  });

  test('High: the gate acting on a verdict of one head after the pull request moved to another, merging code nobody judged', async () => {
    const w = await shared('gated');
    const { session, path, branch, sha } = await pushedPull(w, 64, {
      manifest: NO_UI_MANIFEST,
      changed: ['src/lib.rs'],
    });
    await commitFile(session, path, 'moved-on.ts');
    const moved = await headOf(w, path);
    expect(moved).not.toBe(sha);
    routeCiGreen(w, moved);
    api.route('GET', `/repos/${w.slug}/pulls`, () => {
      if (apiCount('GET', `/repos/${w.slug}/pulls/64`) > 0) {
        api.route('GET', `/repos/${w.slug}/pulls/64`, {
          body: {
            number: 64,
            state: 'open',
            title: 'Work',
            head: { ref: branch, sha: moved },
            base: { ref: 'main' },
          },
        });
      }
      return { body: [] };
    });
    try {
      const asked = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
      requestOf(asked.text);
      expect(asked.text).toContain(`not the ${sha.slice(0, 7)} being merged`);
      expect(mergesOf(w, 64)).toBe(0);
    } finally {
      api.route('GET', `/repos/${w.slug}/pulls`, { body: [] });
    }
  });

  test('High: the gate merging into a base its verdict was never judged against, after the pull request was retargeted; allowed only for the base the verdict read', async () => {
    const { autoMergeDecision } = await import('../modules/autoMerge/autoMerge');
    const w = await shared('gated');
    const { sha } = await pushedPull(w, 67, { manifest: NO_UI_MANIFEST, changed: ['src/lib.rs'] });
    const asked = (baseRef: string): ReturnType<typeof autoMergeDecision> =>
      autoMergeDecision({
        userId: w.user,
        projectId: w.project,
        prNumber: 67,
        headSha: sha,
        baseRef,
        draft: false,
      });
    expect(await asked('main')).toMatchObject({ allowed: true });
    expect(await asked('release')).toEqual({
      allowed: false,
      why: 'its verdict was judged against base main, not the release being merged into',
      hubMerges: false,
    });
  });

  test.each([
    ['no branch protection', 65, false],
    ['a token that cannot read branch protection', 66, true],
  ] as Array<[string, number, boolean]>)(
    'High: a project with a valid manifest and %s waiting for the owner, filing a card, or merging a pull request unchecked',
    async (_name, number, denied) => {
      const w = await world('gated');
      const { session } = await pushedPull(w, number, {
        manifest: NO_UI_MANIFEST,
        changed: ['src/lib.rs'],
      });
      if (denied) routeUnshownProtection(w);
      else routeChecks(w, []);
      const merged = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(merged.text).toContain('Done at once');
      expect(merged.text).not.toContain('Submitted as git request');
      expect(mergesOf(w, number)).toBe(1);
      expect(await pendingFor(w)).toEqual([]);
      expect(await readinessCards(w)).toEqual([]);
      expect((await verdictOf(w, number)).verdict).toBe('wouldAutoMerge');
    },
  );

  test('High: a gated pull request merging while a check its manifest names never reported on the head', async () => {
    const w = await world('gated');
    const { session, sha } = await pushedPull(w, 68, {
      manifest: NO_UI_MANIFEST,
      changed: ['src/lib.rs'],
    });
    routeChecks(w, []);
    api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
      body: {
        check_runs: [
          {
            id: 1,
            name: 'lint',
            app: { slug: 'github-actions' },
            status: 'completed',
            conclusion: 'success',
          },
        ],
      },
    });
    const asked = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    requestOf(asked.text);
    expect(asked.text).toContain('auto-merge gate did not apply');
    expect(asked.text).toContain('Checks the manifest names did not pass on this commit: ci');
    expect(mergesOf(w, 68)).toBe(0);
    expect((await verdictOf(w, 68)).verdict).toBe('noProof');
  });

  test("High: the decline path failing, a project set to 'always ask' still getting a readiness card or its merge not going to the owner", async () => {
    const w = await world('gated');
    await (
      await import('../database/models/Project')
    ).default.update(
      { gitApprovals: { ...approvalsOfMode('gated'), merge: 'always' } },
      { where: { id: w.project } },
    );
    const { session } = await pushedPull(w, 67, {
      manifest: NO_UI_MANIFEST,
      changed: ['src/lib.rs'],
    });
    routeChecks(w, []);
    const asked = await session.call('mcp__hub__pr_merge', { deleteBranch: false });
    requestOf(asked.text);
    expect(asked.text).not.toContain('auto-merge gate did not apply');
    expect(mergesOf(w, 67)).toBe(0);
    expect(await readinessCards(w)).toEqual([]);
  });

  test('Medium: an agent opening a pull request in a project that is not ready without being told, or the owner getting a card', async () => {
    const w = await world('gated');
    const branch = 'agent/gate-68';
    const { session, sha } = await withCommit(w, branch, {
      pushed: true,
      files: { 'verification.json': NO_UI_MANIFEST },
    });
    routeChecks(w, []);
    api.route('POST', `/repos/${w.slug}/pulls`, {
      body: {
        number: 68,
        state: 'open',
        title: 'Work',
        html_url: `https://github.com/${w.slug}/pull/68`,
        updated_at: '2026-12-24T10:00:00Z',
        head: { ref: branch, sha },
        base: { ref: 'main' },
      },
    });
    const opened = await session.call('mcp__hub__pr_create', { title: 'Work', body: 'Work' });
    expect(opened.text).toContain('not ready for auto-merge, missing:');
    expect(await readinessCards(w)).toEqual([]);
    expect((await detailOf(w, requestOf(opened.text))).proposed['draft']).toBe(true);
  });

  describe("the hub merges a gated project's pull requests by itself", () => {
    afterEach(async () => {
      const { default: Project } = await import('../database/models/Project');
      const { Op } = await import('sequelize');
      await Project.update({ githubUrl: null }, { where: { githubUrl: { [Op.ne]: null } } });
    });

    const sweepOnce = async (): Promise<void> => {
      const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');
      await sweepVerdicts();
    };

    const routeCiOutcome = (w: World, sha: string, conclusion: string | null): void => {
      api.route('GET', `/repos/${w.slug}/commits/${sha}/check-runs`, {
        body: {
          check_runs: [
            {
              id: 1,
              name: READY_CHECK,
              app: { slug: 'github-actions' },
              status: conclusion === null ? 'in_progress' : 'completed',
              conclusion,
            },
          ],
        },
      });
    };

    const releaseOnce = async (w: World, judged: Array<number>): Promise<void> => {
      for (const number of judged) await verdictOf(w, number);
      const { default: Project } = await import('../database/models/Project');
      const { asGithub, gitTokenOf, repoProjectFrom } =
        await import('../modules/worktrees/project');
      const { listOpenPulls } = await import('../modules/pullList/githubPulls');
      const { releaseWaitingPulls } = await import('../modules/autoMerge/releaseSweep');
      const project = repoProjectFrom((await Project.findByPk(w.project)) as never);
      const token = await gitTokenOf(project.userId);
      const pulls = await listOpenPulls(token, w.slug);
      await releaseWaitingPulls(asGithub(project), token, pulls, new Date());
    };

    test('High: the owner asked to approve a one-way pull request while its CI is failed, instead of once CI is green; a request left in the Inbox after the pull request was merged or closed on GitHub', async () => {
      const w = await world('gated');
      const merged = await hubPull(w, 91, ['db/migrations/20261212_merged.sql']);
      const closed = await hubPull(w, 92, ['db/migrations/20261212_closed.sql']);
      routeChecks(w, []);
      routeOpen(w, [merged, closed]);
      for (const pull of [merged, closed]) routeCiOutcome(w, pull.sha, 'failure');
      await releaseOnce(w, [91, 92]);
      expect(await pendingFor(w)).toEqual([]);

      for (const pull of [merged, closed]) routeCiOutcome(w, pull.sha, 'success');
      await releaseOnce(w, [91, 92]);
      const asked = await pendingFor(w);
      expect(asked).toHaveLength(2);

      const ended = (pull: HubPull, how: 'merged' | 'closed'): void =>
        api.route('GET', `/repos/${w.slug}/pulls/${pull.number}`, {
          body: {
            number: pull.number,
            state: 'closed',
            merged: how === 'merged',
            merged_at: how === 'merged' ? '2026-12-12T10:00:00Z' : null,
            title: 'Work',
            html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: pull.branch, sha: pull.sha },
            base: { ref: 'main' },
          },
        });
      ended(merged, 'merged');
      ended(closed, 'closed');
      routeOpen(w, []);
      await releaseOnce(w, []);
      expect(await pendingFor(w)).toEqual([]);
      const notes = await Promise.all(
        asked.map(
          async ({ id }) => (await h.api(w.user, 'GET', `/api/v1/library-changes/${id}`)).json,
        ),
      );
      expect(notes.map((one: { status: string }) => one.status)).toEqual([
        'withdrawn',
        'withdrawn',
      ]);
      expect(notes.map((one: { decisionNote: string }) => one.decisionNote).toSorted()).toEqual([
        'Pull request #91 was merged on GitHub, so nothing here needs your decision.',
        'Pull request #92 was closed on GitHub, so nothing here needs your decision.',
      ]);
    });

    test('High: three ready pull requests in a project with no branch protection filing Inbox items, or the hub not merging the two two-way ones and asking about the one-way one', async () => {
      const w = await world('gated');
      const first = await hubPull(w, 71, ['src/lib.rs']);
      const second = await hubPull(w, 72, ['src/main.rs']);
      const oneWay = await hubPull(w, 73, ['db/migrations/20261211_add_orders.sql']);
      routeChecks(w, []);
      routeOpen(w, [first, second, oneWay]);
      await sweepOnce();
      expect([71, 72, 73].map((number) => mergesOf(w, number))).toEqual([1, 1, 0]);
      const asked = await pendingFor(w);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.targetName).toContain('#73');
      const detail = await detailOf(w, asked[0]?.id ?? 0);
      expect(detail.proposed['commit']).toBe(oneWay.sha);
      expect(await readinessCards(w)).toEqual([]);

      await sweepOnce();
      expect((await pendingFor(w)).map(({ id }) => id)).toEqual([asked[0]?.id ?? 0]);
      expect([71, 72, 73].map((number) => mergesOf(w, number))).toEqual([1, 1, 0]);
    });

    test('High: a pull request that moved after the hub looked being merged or asked about at the head it had before, or its old request staying open beside the new one or after the merge', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 74, ['src/lib.rs']);
      routeOpen(w, [pull]);
      expect((await verdictOf(w, 74)).verdict).toBe('wouldAutoMerge');
      const moveHead = async (file: string, migration: string): Promise<string> => {
        await commitFile(pull.session, pull.path, file);
        const moved = await headOf(w, pull.path);
        routeCiGreen(w, moved);
        api.route('GET', `/repos/${w.slug}/pulls/74`, {
          body: {
            number: 74,
            state: 'open',
            title: 'Work',
            html_url: `https://github.com/${w.slug}/pull/74`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: pull.branch, sha: moved },
            base: { ref: 'main' },
          },
        });
        api.route('GET', `/repos/${w.slug}/pulls/74/files`, {
          body: [{ filename: migration, status: 'added' }],
        });
        routeOpen(w, [{ ...pull, sha: moved }]);
        await sweepOnce();
        return moved;
      };
      const firstMove = await moveHead('moved-on.ts', 'db/migrations/20261211_moved.sql');
      expect(mergesOf(w, 74)).toBe(0);
      const [asked] = await pendingFor(w);
      expect(await pendingFor(w)).toHaveLength(1);
      expect((await detailOf(w, asked?.id ?? 0)).proposed['commit']).toBe(firstMove);

      const secondMove = await moveHead('moved-again.ts', 'db/migrations/20261211_again.sql');
      const [replacement] = await pendingFor(w);
      expect(await pendingFor(w)).toHaveLength(1);
      expect(replacement?.id).not.toBe(asked?.id);
      expect((await detailOf(w, replacement?.id ?? 0)).proposed['commit']).toBe(secondMove);
      expect(mergesOf(w, 74)).toBe(0);

      await moveHead('moved-twice.ts', 'src/moved-twice.rs');
      expect(mergesOf(w, 74)).toBe(1);
      expect(await pendingFor(w)).toEqual([]);
    });

    test('High: the sweep merging into a base the pull request was retargeted to after its verdict was judged against another', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 79, ['src/lib.rs']);
      routeOpen(w, [pull]);
      const pullPath = `/repos/${w.slug}/pulls/79`;
      const readsOfBothVerdicts = 4;
      api.route('GET', pullPath, () => ({
        body: {
          number: 79,
          state: 'open',
          draft: false,
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/79`,
          updated_at: '2026-12-24T10:00:00Z',
          head: { ref: pull.branch, sha: pull.sha },
          base: { ref: apiCount('GET', pullPath) > readsOfBothVerdicts ? 'release' : 'main' },
        },
      }));
      await sweepOnce();
      expect(apiCount('GET', pullPath)).toBeGreaterThan(readsOfBothVerdicts);
      expect(mergesOf(w, 79)).toBe(0);
    });

    test('High: a draft merged because its verdict is wouldAutoMerge, by the sweep or by pr_merge, or not merged once it is ready', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 76, ['src/lib.rs']);
      const pullBody = (draft: boolean): Record<string, unknown> => ({
        number: 76,
        state: 'open',
        draft,
        title: 'Work',
        html_url: `https://github.com/${w.slug}/pull/76`,
        updated_at: '2026-12-24T10:00:00Z',
        head: { ref: pull.branch, sha: pull.sha },
        base: { ref: 'main' },
      });
      api.route('GET', `/repos/${w.slug}/pulls/76`, { body: pullBody(true) });
      routeOpen(w, [{ ...pull, draft: true }]);
      expect((await verdictOf(w, 76)).verdict).toBe('wouldAutoMerge');
      await sweepOnce();
      const asked = await pull.session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(asked.text).toContain('Nothing was asked of the owner');
      expect(mergesOf(w, 76)).toBe(0);
      expect(await pendingFor(w)).toEqual([]);
      api.route('GET', `/repos/${w.slug}/pulls/76`, { body: pullBody(false) });
      routeOpen(w, [pull]);
      await sweepOnce();
      expect(mergesOf(w, 76)).toBe(1);
    });

    test("High: the hub merging or filing a request for a pull request that no agent of the hub opened, or that a person opened while an agent's pr_create waited for approval", async () => {
      const w = await world('gated');
      routeChecks(w);
      const plain = await pushedPull(w, 77, { manifest: NO_UI_MANIFEST, changed: ['src/lib.rs'] });
      const migration = await pushedPull(w, 78, {
        manifest: NO_UI_MANIFEST,
        changed: ['db/migrations/20261211_human.sql'],
      });
      const raced = await pushedPull(w, 81, { manifest: NO_UI_MANIFEST, changed: ['src/lib.rs'] });
      const headRoute = `/repos/${w.slug}/pulls?state=all&per_page=100&head=${encodeURIComponent(`${OWNER}:${raced.branch}`)}`;
      api.route('GET', headRoute, { body: [] });
      await (await rowOf(raced.session.sessionId)).update({ prNumber: null });
      const asked = requestOf(
        (await raced.session.call('mcp__hub__pr_create', { title: 'T', body: '' })).text,
      );
      api.route('GET', headRoute, {
        body: [
          {
            number: 81,
            state: 'open',
            title: 'A person opened this',
            html_url: `https://github.com/${w.slug}/pull/81`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: raced.branch, sha: raced.sha },
            base: { ref: 'main' },
          },
        ],
      });
      expect(await approve(w, asked)).toBe(200);
      routeOpen(w, [
        { number: 77, sha: plain.sha, branch: plain.branch },
        { number: 78, sha: migration.sha, branch: migration.branch },
        { number: 81, sha: raced.sha, branch: raced.branch },
      ]);
      expect(
        [await verdictOf(w, 77), await verdictOf(w, 78), await verdictOf(w, 81)].map(
          ({ verdict }) => verdict,
        ),
      ).toEqual(['wouldAutoMerge', 'needsChief', 'wouldAutoMerge']);
      await sweepOnce();
      expect([77, 78, 81].map((number) => mergesOf(w, number))).toEqual([0, 0, 0]);
      expect(await pendingFor(w)).toEqual([]);
    });

    const finishDriveOf = async (
      w: World,
      pull: HubPull,
      route: string,
      kind: 'script' | 'manual' = 'script',
    ): Promise<void> => {
      const { appendRoute, finishDrive, insertOpenDrive } =
        await import('../modules/browserDriver/driveLog');
      const driveId = await insertOpenDrive({
        userId: w.user,
        sessionId: null,
        projectId: w.project,
        prNumber: pull.number,
        prHeadSha: pull.sha,
        kind,
      });
      await appendRoute(driveId, { route, at: new Date().toISOString() });
      await finishDrive(driveId, { status: 'finished', endReason: 'done', artifactId: null });
    };

    const holdOf = async (w: World, pull: HubPull & { session: Caller }): Promise<string> => {
      api.route('GET', `/repos/${w.slug}/pulls/${pull.number}`, {
        body: {
          number: pull.number,
          state: mergesOf(w, pull.number) === 0 ? 'open' : 'closed',
          merged: mergesOf(w, pull.number) > 0,
          draft: false,
          title: 'Work',
          body: 'Work',
          html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
          updated_at: '2026-12-24T10:00:00Z',
          head: { ref: pull.branch, sha: pull.sha },
          base: { ref: 'main' },
          mergeable: true,
          mergeable_state: 'clean',
        },
      });
      api.route('GET', `/repos/${w.slug}/pulls/${pull.number}/reviews`, { body: [] });
      api.route('GET', `/repos/${w.slug}/issues/${pull.number}/comments`, { body: [] });
      return (await pull.session.call('mcp__hub__pr_read', { number: pull.number })).text;
    };

    test("High: a 'never ask' project merging a pull request whose front-end path no drive reached (PR #313 merged at 4 of 21 paths driven), by pr_merge or by the sweep, a server-only one being held with it, or a per-action drive of the path counted, or a scripted drive finished after the pass not releasing it", async () => {
      const w = await world('auto');
      const frontEnd = await hubPull(w, 131, ['client/src/cart/Cart.vue'], {
        manifest: READY_MANIFEST,
      });
      const serverOnly = await hubPull(w, 132, ['server/cart/total.ts'], {
        manifest: READY_MANIFEST,
      });
      routeChecks(w, [READY_CHECK]);
      routeOpen(w, [frontEnd, serverOnly]);
      const refused = await frontEnd.session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(refused.error).toBe(true);
      expect(refused.text).toContain('undriven paths: client/src/cart/Cart.vue');
      expect(refused.text).toContain('browser_run_script');
      expect(mergesOf(w, 131)).toBe(0);
      await sweepOnce();
      expect([131, 132].map((number) => mergesOf(w, number))).toEqual([0, 1]);
      const held = await holdOf(w, frontEnd);
      expect(held).toContain('Auto-merge: the hub is holding this pull request');
      expect(held).toContain('undriven paths: client/src/cart/Cart.vue');
      expect(await pendingFor(w)).toEqual([]);

      await finishDriveOf(w, frontEnd, '/cart', 'manual');
      routeOpen(w, [frontEnd]);
      await sweepOnce();
      expect(mergesOf(w, 131)).toBe(0);
      expect(await holdOf(w, frontEnd)).toContain('undriven paths: client/src/cart/Cart.vue');

      await finishDriveOf(w, frontEnd, '/cart');
      routeOpen(w, [frontEnd]);
      await sweepOnce();
      expect(mergesOf(w, 131)).toBe(1);
    });

    test("High: a 'never ask' project holding a front-end change although its manifest waives ui-proof", async () => {
      const w = await world('auto');
      const waived = JSON.stringify({
        categories: {
          ...JSON.parse(READY_MANIFEST).categories,
          'ui-proof': { waived: 'Chief, 2026-12-13: no proof gate for this project' },
        },
      });
      const pull = await hubPull(w, 133, ['client/src/cart/Cart.vue'], { manifest: waived });
      routeChecks(w, [READY_CHECK]);
      routeOpen(w, [pull]);
      await sweepOnce();
      expect(mergesOf(w, 133)).toBe(1);
    });

    test('High: a gated project merging a front-end change no drive reached, by pr_merge or by the sweep, holding a server-only change as an unmapped file, or not merging once a drive finishes after the verdict was judged', async () => {
      const w = await world('gated');
      const frontEnd = await hubPull(w, 134, ['client/src/cart/Cart.vue'], {
        manifest: READY_MANIFEST,
      });
      const serverOnly = await hubPull(w, 135, ['server/cart/total.ts'], {
        manifest: READY_MANIFEST,
      });
      routeChecks(w);
      routeOpen(w, [frontEnd, serverOnly]);
      await frontEnd.session.call('mcp__hub__pr_merge', { deleteBranch: false });
      expect(mergesOf(w, 134)).toBe(0);
      expect((await verdictOf(w, 134)).verdict).toBe('noProof');
      await sweepOnce();
      expect([134, 135].map((number) => mergesOf(w, number))).toEqual([0, 1]);
      const held = await holdOf(w, frontEnd);
      expect(held).toContain('Auto-merge: the hub is holding this pull request');
      expect(held).toContain('undriven paths: client/src/cart/Cart.vue');

      await finishDriveOf(w, frontEnd, '/cart');
      routeOpen(w, [frontEnd]);
      await sweepOnce();
      expect(mergesOf(w, 134)).toBe(1);
    });

    test('High: the sweep asking the owner to merge a pull request with no proof, which waits for its author, and keeping its request from before', async () => {
      const w = await world('gated');
      routeChecks(w);
      const made = await pushedPull(w, 82, {
        manifest: READY_MANIFEST,
        map: FEATURE_MAP,
        changed: ['client/src/cart/Cart.vue'],
      });
      const { recordSessionPull } = await import('../modules/sessionPulls/store');
      await recordSessionPull({
        userId: w.user,
        projectId: w.project,
        prNumber: 82,
        sessionId: made.session.sessionId,
      });
      routeOpen(w, [{ number: 82, sha: made.sha, branch: made.branch }]);
      const earlier = requestOf(
        (await made.session.call('mcp__hub__pr_merge', { deleteBranch: false })).text,
      );
      expect((await verdictOf(w, 82)).verdict).toBe('noProof');
      expect((await pendingFor(w)).map(({ id }) => id)).toEqual([earlier]);
      await sweepOnce();
      expect(await pendingFor(w)).toEqual([]);
      await sweepOnce();
      expect(await pendingFor(w)).toEqual([]);
      expect(mergesOf(w, 82)).toBe(0);
    });

    test('High: a request the owner rejected coming back for the same head, or no request coming for a new head', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 83, ['db/migrations/20261211_add_orders.sql']);
      routeOpen(w, [pull]);
      await sweepOnce();
      const [asked] = await pendingFor(w);
      expect(await pendingFor(w)).toHaveLength(1);
      const rejected = await h.api(
        w.user,
        'POST',
        `/api/v1/library-changes/${asked?.id ?? 0}/reject`,
      );
      expect(rejected.status).toBe(200);
      await sweepOnce();
      await sweepOnce();
      expect(await pendingFor(w)).toEqual([]);

      await commitFile(pull.session, pull.path, 'new-head.ts');
      const moved = await headOf(w, pull.path);
      routeCiGreen(w, moved);
      api.route('GET', `/repos/${w.slug}/pulls/83`, {
        body: {
          number: 83,
          state: 'open',
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/83`,
          updated_at: '2026-12-24T10:00:00Z',
          head: { ref: pull.branch, sha: moved },
          base: { ref: 'main' },
        },
      });
      api.route('GET', `/repos/${w.slug}/pulls/83/files`, {
        body: [{ filename: 'db/migrations/20261211_add_orders.sql', status: 'added' }],
      });
      routeOpen(w, [{ ...pull, sha: moved }]);
      await sweepOnce();
      const [again] = await pendingFor(w);
      expect(await pendingFor(w)).toHaveLength(1);
      expect((await detailOf(w, again?.id ?? 0)).proposed['commit']).toBe(moved);
    });

    test('High: the hub trying to merge a pull request GitHub reports as conflicting, asking the owner about it, or reading it again every pass', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 82, ['db/migrations/20261212_conflicted.sql']);
      routeOpen(w, [pull]);
      const pullPath = `/repos/${w.slug}/pulls/82`;
      api.route('GET', pullPath, {
        body: {
          number: 82,
          state: 'open',
          draft: false,
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/82`,
          updated_at: '2026-12-24T10:00:00Z',
          head: { ref: pull.branch, sha: pull.sha },
          base: { ref: 'main' },
          mergeable: false,
          mergeable_state: 'dirty',
        },
      });
      await sweepOnce();
      const readsAfterFirstPass = apiCount('GET', pullPath);
      await sweepOnce();
      expect(apiCount('GET', pullPath)).toBe(readsAfterFirstPass);
      const view = (
        await h.api(w.user, 'GET', `/api/v1/projects/${w.project}/pulls/82/door-verdict`)
      ).json as { verdict: string; reasons: Array<{ kind: string }> };
      expect(view.verdict).toBe('noProof');
      expect(view.reasons.map(({ kind }) => kind)).toEqual(['conflict']);
      expect(mergesOf(w, 82)).toBe(0);
      expect(await pendingFor(w)).toEqual([]);
    });

    test('High: the hub retrying a merge GitHub refused at the same head on every pass, or not trying again once the head moved', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 83, ['src/lib.rs']);
      routeOpen(w, [pull]);
      api.route('PUT', `/repos/${w.slug}/pulls/83/merge`, {
        status: 405,
        body: { message: 'Base branch was modified. Review and try the merge again.' },
      });
      const listOpen = (sha: string): void =>
        api.route('GET', `/repos/${w.slug}/pulls`, () => ({
          body: [
            {
              number: 83,
              state: 'open',
              draft: false,
              title: 'Work',
              html_url: `https://github.com/${w.slug}/pull/83`,
              updated_at: '2026-12-11T10:00:00Z',
              labels: [],
              head: { sha, ref: pull.branch, repo: { full_name: w.slug } },
              base: { ref: 'main' },
            },
          ],
        }));
      listOpen(pull.sha);
      await sweepOnce();
      expect(mergesOf(w, 83)).toBe(1);
      await sweepOnce();
      await sweepOnce();
      expect(mergesOf(w, 83)).toBe(1);

      await commitFile(pull.session, pull.path, 'after-refusal.ts');
      const moved = await headOf(w, pull.path);
      routeCiGreen(w, moved);
      api.route('GET', `/repos/${w.slug}/pulls/83`, {
        body: {
          number: 83,
          state: 'open',
          draft: false,
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/83`,
          updated_at: '2026-12-24T10:00:00Z',
          head: { ref: pull.branch, sha: moved },
          base: { ref: 'main' },
        },
      });
      listOpen(moved);
      await sweepOnce();
      expect(mergesOf(w, 83)).toBe(2);
    });

    test('High: one pull request merged twice when the sweep and pr_merge run together', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 79, ['src/lib.rs']);
      routeOpen(w, [pull]);
      api.route('PUT', `/repos/${w.slug}/pulls/79/merge`, async () => {
        for (let waited = 0; mergesOf(w, 79) < 2 && waited < 1500; waited += 20) {
          await Bun.sleep(20);
        }
        api.route('GET', `/repos/${w.slug}/pulls/79`, {
          body: {
            number: 79,
            state: 'closed',
            merged: true,
            title: 'Work',
            html_url: `https://github.com/${w.slug}/pull/79`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: pull.branch, sha: pull.sha },
            base: { ref: 'main' },
          },
        });
        return { body: { merged: true } };
      });
      const [merged] = await Promise.all([
        pull.session.call('mcp__hub__pr_merge', { deleteBranch: false }),
        sweepOnce(),
      ]);
      expect(merged.error).toBe(false);
      expect(mergesOf(w, 79)).toBe(1);
    });

    test('High: the hub not merging a two-way pull request whose worktree is gone, so it waits for ever, or deleting its head branch once that branch is protected', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 80, ['src/lib.rs']);
      routeOpen(w, [pull]);
      const removed = await pull.session.call('mcp__hub__worktree_remove');
      expect(removed.error).toBe(false);
      api.route('GET', `/repos/${w.slug}/git/ref/heads/${pull.branch}`, {
        body: { object: { sha: pull.sha } },
      });
      api.route('GET', `/repos/${w.slug}/branches/${pull.branch}`, { body: { protected: true } });
      await sweepOnce();
      expect(mergesOf(w, 80)).toBe(1);
      expect(apiCount('DELETE', `/repos/${w.slug}/git/refs/heads/${pull.branch}`)).toBe(0);
      expect(await pendingFor(w)).toEqual([]);
    });

    test("High: an agent reading a pull request the hub holds under 'never ask' (a check the manifest names skipped, or no hub session opened it) and not being told why, or a merged one still shown as held", async () => {
      const w = await world('auto');
      const skippedCheck = await hubPull(w, 111, [
        'infra/ghcr/compose.yml',
        '.github/workflows/ghcr.yml',
      ]);
      const strangerMade = await pushedPull(w, 112, {
        manifest: NO_UI_MANIFEST,
        changed: ['src/stranger.rs'],
      });
      const stranger = { number: 112, sha: strangerMade.sha, branch: strangerMade.branch };
      const merged = await hubPull(w, 113, ['src/lib.rs']);
      routeChecks(w, [READY_CHECK]);
      routeOpen(w, [skippedCheck, stranger, merged]);
      routeCiOutcome(w, skippedCheck.sha, 'skipped');
      await sweepOnce();
      const readOf = async (pull: HubPull & { session: Caller }): Promise<string> => {
        api.route('GET', `/repos/${w.slug}/pulls/${pull.number}`, {
          body: {
            number: pull.number,
            state: mergesOf(w, pull.number) === 0 ? 'open' : 'closed',
            merged: mergesOf(w, pull.number) > 0,
            draft: false,
            title: 'Work',
            body: 'Work',
            html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: pull.branch, sha: pull.sha },
            base: { ref: 'main' },
            mergeable: true,
            mergeable_state: 'clean',
          },
        });
        api.route('GET', `/repos/${w.slug}/pulls/${pull.number}/reviews`, { body: [] });
        api.route('GET', `/repos/${w.slug}/issues/${pull.number}/comments`, { body: [] });
        return (await pull.session.call('mcp__hub__pr_read', { number: pull.number })).text;
      };

      const skipped = await readOf(skippedCheck);
      expect(skipped).toContain('Auto-merge: the hub is holding this pull request');
      expect(skipped).toContain('verification.json names');
      expect(mergesOf(w, 111)).toBe(0);

      const unrecorded = await readOf({ ...stranger, session: strangerMade.session });
      expect(unrecorded).toContain('no hub session opened it');

      expect(mergesOf(w, 113)).toBe(1);
      expect(await readOf(merged)).not.toContain('Auto-merge:');
    });

    test("High: a ready 'never ask' pull request left unmerged, and unlogged, because an earlier project of the same owner met a GitHub refusal in the pass", async () => {
      const lower = await world('gated');
      const w = await world('auto');
      const ready = await hubPull(w, 121, ['infra/ghcr/compose.yml', '.github/workflows/ghcr.yml']);
      routeChecks(w, [READY_CHECK]);
      routeOpen(w, [ready]);
      api.route('GET', `/repos/${lower.slug}/pulls`, {
        status: 429,
        body: { message: 'rate limit' },
        headers: { 'x-ratelimit-remaining': '0' },
      });
      const warn = spyOn(console, 'warn');
      warn.mockClear();
      await sweepOnce();
      const warnings = warn.mock.calls.map(([line]) => String(line));
      expect(mergesOf(w, 121)).toBe(1);
      expect(warnings.some((line) => line.includes(`skipped project ${lower.project}`))).toBe(true);
    });

    test("High: a 'never ask' project's hub-opened pull requests not merging by themselves once checks pass, or a draft or one with a failing or pending check merging, or the owner being asked", async () => {
      const w = await world('auto');
      const green = await hubPull(w, 101, ['src/lib.rs']);
      const draft = await hubPull(w, 102, ['src/draft.rs']);
      const failing = await hubPull(w, 103, ['src/failing.rs']);
      const pending = await hubPull(w, 104, ['src/pending.rs']);
      routeChecks(w, [READY_CHECK]);
      routeOpen(w, [green, { ...draft, draft: true }, failing, pending]);
      routeCiOutcome(w, failing.sha, 'failure');
      routeCiOutcome(w, pending.sha, null);
      await sweepOnce();
      expect([101, 102, 103, 104].map((number) => mergesOf(w, number))).toEqual([1, 0, 0, 0]);
      expect(await pendingFor(w)).toEqual([]);

      await sweepOnce();
      expect([101, 102, 103, 104].map((number) => mergesOf(w, number))).toEqual([1, 0, 0, 0]);

      routeCiOutcome(w, pending.sha, 'success');
      routeCiOutcome(w, failing.sha, 'success');
      routeOpen(w, [{ ...draft, draft: true }, failing, pending]);
      await sweepOnce();
      expect([101, 102, 103, 104].map((number) => mergesOf(w, number))).toEqual([1, 0, 1, 1]);
      expect(await pendingFor(w)).toEqual([]);
    });

    const settleEvents = async (): Promise<void> => {
      const { whenEvaluationsSettle } = await import('../modules/autoMerge');
      await whenEvaluationsSettle();
    };

    test('High: a pull request whose last missing proof is a drive waiting for the next 2-minute pass to merge, a drive that did not reach the path merging it, or a drive finishing with nothing else missing leaving it unmerged', async () => {
      const w = await world('gated');
      const pull = await hubPull(w, 140, ['client/src/cart/Cart.vue'], {
        manifest: READY_MANIFEST,
      });
      routeChecks(w);
      routeOpen(w, [pull]);
      expect((await verdictOf(w, 140)).verdict).toBe('noProof');

      await finishDriveOf(w, pull, '/cart', 'manual');
      await settleEvents();
      expect(mergesOf(w, 140)).toBe(0);

      await finishDriveOf(w, pull, '/cart');
      await settleEvents();
      expect(mergesOf(w, 140)).toBe(1);
    });

    test('High: pr_update readyForReview on a draft whose checks and proof are green waiting for the next 2-minute pass to merge it, or merging a draft whose CI is still running', async () => {
      const w = await world('gated');
      routeChecks(w);
      const green = await hubPull(w, 141, ['src/lib.rs']);
      const running = await hubPull(w, 142, ['src/main.rs']);
      routeCiOutcome(w, running.sha, null);
      const draftBody = (pull: HubPull, draft: boolean): Record<string, unknown> => ({
        number: pull.number,
        state: 'open',
        draft,
        node_id: `PR_${pull.number}`,
        title: 'Work',
        html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
        updated_at: '2026-12-24T10:00:00Z',
        head: { ref: pull.branch, sha: pull.sha },
        base: { ref: 'main' },
      });
      const pulls = [green, running];
      let draft = true;
      for (const pull of pulls) {
        api.route('GET', `/repos/${w.slug}/pulls/${pull.number}`, () => ({
          body: draftBody(pull, draft),
        }));
      }
      routeOpen(
        w,
        pulls.map((pull) => ({ ...pull, draft: true })),
      );
      api.route('POST', '/graphql', () => {
        draft = false;
        routeOpen(w, pulls);
        return { body: { data: {} } };
      });
      await sweepOnce();
      expect([141, 142].map((number) => mergesOf(w, number))).toEqual([0, 0]);

      expect(
        (await green.session.call('mcp__hub__pr_update', { readyForReview: true })).error,
      ).toBe(false);
      await settleEvents();
      expect(mergesOf(w, 141)).toBe(1);

      expect(
        (await running.session.call('mcp__hub__pr_update', { readyForReview: true })).error,
      ).toBe(false);
      await settleEvents();
      expect(mergesOf(w, 142)).toBe(0);
    });

    const deliverCiFinished = async (
      w: World,
      sha: string,
      secret: string,
    ): Promise<{ status: number }> => {
      const { receiveDelivery } = await import('../modules/githubWebhook/receive');
      const { signatureOf } = await import('../modules/githubWebhook/signature');
      const rawBody = JSON.stringify({
        action: 'completed',
        repository: { full_name: w.slug },
        check_suite: { head_sha: sha },
      });
      return receiveDelivery({
        event: 'check_suite',
        signature: signatureOf(secret, rawBody),
        rawBody,
      });
    };

    test('High: a pull request whose CI just turned green waiting for the next 2-minute pass to merge, a delivery GitHub did not sign merging it, or a delivery while a check still runs merging it', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 143, ['src/lib.rs']);
      routeOpen(w, [pull]);
      const { ensureWebhookSecret } = await import('../modules/secrets/webhookSecret');
      const secret = await ensureWebhookSecret(w.user);

      routeCiOutcome(w, pull.sha, null);
      expect((await deliverCiFinished(w, pull.sha, secret)).status).toBe(202);
      await settleEvents();
      expect(mergesOf(w, 143)).toBe(0);

      routeCiOutcome(w, pull.sha, 'success');
      expect((await deliverCiFinished(w, pull.sha, 'not-the-secret')).status).toBe(401);
      await settleEvents();
      expect(mergesOf(w, 143)).toBe(0);

      expect((await deliverCiFinished(w, pull.sha, secret)).status).toBe(202);
      await settleEvents();
      expect(mergesOf(w, 143)).toBe(1);
    });

    test('High: a sweep pass working from a pull request list that is a moment old merging a pull request an event run already merged, or one that went back to draft', async () => {
      const w = await world('gated');
      routeChecks(w);
      const merged = await hubPull(w, 144, ['src/lib.rs']);
      const redrafted = await hubPull(w, 146, ['src/main.rs']);
      routeOpen(w, [merged, redrafted]);
      api.route('GET', `/repos/${w.slug}/pulls`, () => ({
        body: [merged, redrafted].map((pull) => ({
          number: pull.number,
          state: 'open',
          draft: false,
          title: 'Work',
          html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
          updated_at: '2026-12-24T10:00:00Z',
          labels: [],
          head: { sha: pull.sha, ref: pull.branch, repo: { full_name: w.slug } },
          base: { ref: 'main' },
        })),
      }));
      const nowOnGithub = (pull: HubPull, fields: Record<string, unknown>): void =>
        api.route('GET', `/repos/${w.slug}/pulls/${pull.number}`, {
          body: {
            number: pull.number,
            state: 'open',
            title: 'Work',
            html_url: `https://github.com/${w.slug}/pull/${pull.number}`,
            updated_at: '2026-12-24T10:00:00Z',
            head: { ref: pull.branch, sha: pull.sha },
            base: { ref: 'main' },
            ...fields,
          },
        });
      nowOnGithub(merged, { state: 'closed', merged: true });
      nowOnGithub(redrafted, { draft: true });
      await sweepOnce();
      expect([144, 146].map((number) => mergesOf(w, number))).toEqual([0, 0]);
    });

    test('High: a closed pull request leaving the owner a request to approve its merge', async () => {
      const w = await world('gated');
      routeChecks(w);
      const pull = await hubPull(w, 145, ['db/migrations/20261224_add_orders.sql']);
      routeOpen(w, [pull]);
      await sweepOnce();
      expect(await pendingFor(w)).toHaveLength(1);
      const { receiveDelivery } = await import('../modules/githubWebhook/receive');
      const { signatureOf } = await import('../modules/githubWebhook/signature');
      const { ensureWebhookSecret } = await import('../modules/secrets/webhookSecret');
      const rawBody = JSON.stringify({
        action: 'closed',
        repository: { full_name: w.slug },
        pull_request: { number: 145, merged: false, updated_at: '2026-12-24T10:00:00Z' },
      });
      const answer = await receiveDelivery({
        event: 'pull_request',
        signature: signatureOf(await ensureWebhookSecret(w.user), rawBody),
        rawBody,
      });
      expect(answer.status).toBe(202);
      expect(await pendingFor(w)).toEqual([]);
    });
  });
});
