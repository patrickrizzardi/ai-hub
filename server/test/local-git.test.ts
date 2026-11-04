import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * A project with no GitHub repository, whose branches live in the hub's own repository
 * (worktrees/project.ts, git_merge): the worktree tools called through the handler a run is
 * served, bound to a real session of a real project made the way the endpoint makes one
 * (projects.ts saveProject), its git run on its real hub repository, and the owner's approvals
 * through the real Inbox route. The agent's turn is a stub that stays running around each call, as
 * the CLI's run does, and records nothing else.
 *
 * High tier: git_merge is the only way work lands on such a project's default branch, so its gate
 * (the owner's approval, the commit pinned to what was asked, a conflict changing nothing) and the
 * GitHub tools' refusals there are tested at their edges.
 */

const holds: Array<() => void> = [];

const runner: typeof startTurn = () => {
  const ended = Promise.withResolvers<boolean>();
  holds.push(() => {
    ended.resolve(true);
  });
  const done = ended.promise.then((cancelled) => ({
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
  }));
  return {
    send: () => null,
    cancel: () => {
      ended.resolve(true);
    },
    done,
  };
};

const TOOLS = [
  'mcp__hub__worktree_create',
  'mcp__hub__git_commit',
  'mcp__hub__git_merge',
  'mcp__hub__git_push',
  'mcp__hub__pr_create',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

let h: Harness;
const world = { user: 0, account: 0, agent: 0, project: 0, workspace: '', name: '', repo: '' };

beforeAll(async () => {
  h = await startHarness({ runner });
});

let made = 0;

// A fresh project with no GitHub repository, its default branch holding shared.txt.
beforeEach(async () => {
  if (world.user === 0) {
    world.user = await h.newUser();
    world.account = await h.newAccount(world.user);
  }
  made += 1;
  world.name = `Notes ${made}`;
  const project = await h.newHubProject(world.user, world.name);
  world.project = project.id;
  world.workspace = project.workspacePath;
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repo = repoPath(project.id);
  await commitToBranch(world.repo, 'main', { 'shared.txt': 'one\n' });
  world.agent = await h.newAgent(world.user, {
    name: 'Writer',
    tools: [...TOOLS],
    projectIds: [world.project],
  });
});

// keeps the console quiet where a refusal is logged on purpose
const warn = spyOn(console, 'warn').mockImplementation(() => undefined);

afterAll(async () => {
  warn.mockRestore();
  await h.stop();
});

const plain = (text: string): string =>
  text.replace(/^Text between ⟦[0-9a-f]{8}⟧ and .*\n/, '').replaceAll(/⟦\/?[0-9a-f]{8}⟧/g, '');

interface Caller {
  sessionId: string;
  call: (tool: Tool, input?: Record<string, unknown>) => Promise<{ text: string; error: boolean }>;
}

const caller = async (): Promise<Caller> => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { hubToolLimits } = await import('../modules/claude/tools/settings');
  const { hubSettings } = await import('../modules/settings/hubSettings');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  const { user, account, agent, project } = world;
  await Session.create({
    id: sessionId,
    accountId: account,
    userId: user,
    agentId: agent,
    projectId: project,
  });
  const limits = hubToolLimits(await hubSettings());
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId: agent },
    limits,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    call: async (tool, input = {}) => {
      const { runningTurn } = await import('../modules/sessions/turns');
      if (runningTurn(sessionId) === undefined) {
        const { dispatch } = await import('../modules/sessions/dispatch');
        await dispatch({
          userId: user,
          sessionId,
          text: 'run',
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

// Ends the session's held run, as an agent's step ending.
const endRun = async (sessionId: string): Promise<void> => {
  const { runningTurn } = await import('../modules/sessions/turns');
  const turn = runningTurn(sessionId);
  for (const release of holds.splice(0)) release();
  await turn?.done;
};

const setApproval = async (gitApproval: 'ask' | 'auto'): Promise<void> => {
  const answer = await h.api(world.user, 'PUT', `/api/v1/projects/${world.project}`, {
    name: world.name,
    gitApproval,
  });
  expect(answer.status).toBe(200);
};

const tip = async (ref: string): Promise<string | null> => {
  const { repoGit } = await import('../modules/git/repoGit');
  return repoGit.tipOf(world.repo, ref);
};

// A session with a worktree on `branch` holding one commit that changes shared.txt to `content`.
const committed = async (
  branch: string,
  content: string,
): Promise<{ session: Caller; path: string; head: string }> => {
  const session = await caller();
  const made = await session.call('mcp__hub__worktree_create', { branch });
  expect([made.error, made.text]).toEqual([false, expect.stringContaining('from main')]);
  const { default: Worktree } = await import('../database/models/Worktree');
  const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
  const path = row?.path ?? '';
  await writeFile(join(path, 'shared.txt'), content);
  expect((await session.call('mcp__hub__git_commit', { message: 'Work' })).error).toBe(false);
  return { session, path, head: (await tip(`refs/heads/${branch}`)) ?? '' };
};

const changeOf = (text: string): number => Number(/git request (\d+)/.exec(text)?.[1]);

describe('git_merge in a project with no GitHub repository', () => {
  // Bug caught: work landing on the default branch without the owner's approval under 'ask', or not
  // at all once approved; an approval merging a commit the agent did not ask about (its branch
  // moved on since); a merge that conflicts changing the default branch anyway; a branch merged
  // while the default branch moved on not getting a real merge commit (its commits then lost, or
  // the other side's); the shared folder not moved to the merged tip, so agents without a worktree
  // read the old files. Tier: High.
  test.each<[string, (merging: { session: Caller; head: string }) => Promise<void>]>([
    [
      "under 'ask' nothing lands until the owner approves, then a fast-forward lands",
      async ({ session, head }) => {
        const before = await tip('refs/heads/main');
        const asked = await session.call('mcp__hub__git_merge');
        expect(asked.text).toContain('Submitted as git request');
        expect(await tip('refs/heads/main')).toBe(before);
        await endRun(session.sessionId);
        const approved = await h.api(
          world.user,
          'POST',
          `/api/v1/library-changes/${changeOf(asked.text)}/approve`,
        );
        expect(approved.status).toBe(200);
        expect(await tip('refs/heads/main')).toBe(head);
        expect(await readFile(join(world.workspace, 'shared.txt'), 'utf8')).toBe('two\n');
      },
    ],
    [
      'an approval after the branch moved on is refused and merges nothing',
      async ({ session }) => {
        const before = await tip('refs/heads/main');
        const asked = await session.call('mcp__hub__git_merge');
        const { default: Worktree } = await import('../database/models/Worktree');
        const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
        await writeFile(join(row?.path ?? '', 'later.txt'), 'later\n');
        await session.call('mcp__hub__git_commit', { message: 'Later', paths: ['later.txt'] });
        await endRun(session.sessionId);
        const approved = await h.api(
          world.user,
          'POST',
          `/api/v1/library-changes/${changeOf(asked.text)}/approve`,
        );
        expect([approved.status, String(approved.json?.error)]).toEqual([
          409,
          expect.stringContaining('has moved on'),
        ]);
        expect(await tip('refs/heads/main')).toBe(before);
      },
    ],
    [
      "under 'auto' a default branch that moved on gets a merge commit by the hub",
      async ({ session, head }) => {
        await setApproval('auto');
        await commitToBranch(world.repo, 'main', { 'other.txt': 'other\n' });
        const moved = await tip('refs/heads/main');
        const done = await session.call('mcp__hub__git_merge');
        expect([done.error, done.text]).toEqual([false, expect.stringContaining('Done at once')]);
        const { git } = await import('./fakeGithub');
        const parents = await git(world.repo, ['log', '-1', '--format=%P %an', 'refs/heads/main']);
        expect(parents).toBe(`${moved} ${head} AI Hub`);
        expect(await readFile(join(world.workspace, 'other.txt'), 'utf8')).toBe('other\n');
      },
    ],
    [
      'a conflict with the default branch merges nothing and names the file',
      async ({ session }) => {
        await setApproval('auto');
        await commitToBranch(world.repo, 'main', { 'shared.txt': 'three\n' });
        const before = await tip('refs/heads/main');
        const refused = await session.call('mcp__hub__git_merge');
        expect([refused.error, refused.text]).toEqual([
          true,
          expect.stringContaining('conflicts with main in 1 file (shared.txt)'),
        ]);
        expect(await tip('refs/heads/main')).toBe(before);
      },
    ],
  ])('%s', async (_name, scenario) => {
    await setApproval('ask');
    const { session, head } = await committed(`notes/${crypto.randomUUID().slice(0, 8)}`, 'two\n');
    await scenario({ session, head });
    await endRun(session.sessionId);
  });

  // Bug caught: a project with no GitHub repository handed to a tool that reaches GitHub (a push
  // or a pull request sent somewhere, or a refusal that does not say how work lands there), or a
  // GitHub project's work merged around its pull request by git_merge. Tier: High.
  test.each<[string, Tool, boolean, string]>([
    ['git_push with no GitHub repository', 'mcp__hub__git_push', false, 'git_merge'],
    ['pr_create with no GitHub repository', 'mcp__hub__pr_create', false, 'git_merge'],
    ['git_merge on GitHub', 'mcp__hub__git_merge', true, 'pr_merge'],
  ])('%s is refused, naming what to use', async (_name, tool, onGithub, instead) => {
    const { session } = await committed(`notes/${crypto.randomUUID().slice(0, 8)}`, 'two\n');
    if (onGithub) {
      const { default: Project } = await import('../database/models/Project');
      await Project.update(
        { githubUrl: 'https://github.com/octo/notes' },
        { where: { id: world.project } },
      );
    }
    const before = await tip('refs/heads/main');
    const answer = await session.call(tool, { title: 't', body: 'b' });
    expect([answer.error, answer.text]).toEqual([true, expect.stringContaining(instead)]);
    expect(await tip('refs/heads/main')).toBe(before);
    await endRun(session.sessionId);
  });
});
