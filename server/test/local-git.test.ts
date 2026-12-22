import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { git, startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { commitFiles, commitToBranch, everyGitApproval, startHarness } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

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
 * GitHub tools' refusals there are tested at their edges. So is giving such a project a GitHub
 * repository afterwards (projects/attach.ts): one table of the attach's edges through the owner's
 * route, one flow of the agent's request, which waits for the owner whatever the approval switch,
 * and one flow of an empty repository's first push publishing the default branch. GitHub is the
 * harness's fixture directory (file://) for git, and a fake REST API for what the tools ask it.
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
  'mcp__hub__git_sync',
  'mcp__hub__git_push',
  'mcp__hub__pr_create',
  'mcp__hub__git_attach_github',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

let h: Harness;
let api: FakeGithub;
const world = { user: 0, account: 0, agent: 0, project: 0, workspace: '', name: '', repo: '' };

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ runner, githubApi: api.url });
});

let made = 0;

// A fresh project with no GitHub repository, its default branch holding shared.txt.
beforeEach(async () => {
  if (world.user === 0) {
    world.user = await h.newUser();
    world.account = await h.newAccount(world.user);
    await h.newGitToken(world.user);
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
  await api.stop();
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
  await storeConversationMarker(sessionId);
  const limits = hubToolLimits(await hubSettings());
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId: agent },
    limits,
    () => undefined,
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

// 'ask' turns every git approval switch of the project on, 'auto' every one off.
const setApproval = async (mode: 'ask' | 'auto'): Promise<void> => {
  const answer = await h.api(
    world.user,
    'PUT',
    `/api/v1/projects/${world.project}/git-approvals`,
    everyGitApproval(mode === 'ask'),
  );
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

const approve = async (asked: string): Promise<{ status: number; error: string }> => {
  const answer = await h.api(
    world.user,
    'POST',
    `/api/v1/library-changes/${changeOf(asked)}/approve`,
  );
  return { status: answer.status, error: String(answer.json?.error) };
};

describe("a local merge's approval re-checks what it was asked about", () => {
  const askedForMerge = async (): Promise<{ session: Caller; head: string; asked: string }> => {
    await setApproval('ask');
    const { session, head } = await committed(`notes/${crypto.randomUUID().slice(0, 8)}`, 'two\n');
    const asked = (await session.call('mcp__hub__git_merge')).text;
    expect(asked).toContain('Submitted as git request');
    await endRun(session.sessionId);
    return { session, head, asked };
  };

  const rowOfSession = async (sessionId: string) => {
    const { default: Worktree } = await import('../database/models/Worktree');
    return Worktree.findOne({ where: { sessionId } });
  };

  // Bug caught: the approval read the worktree before it waited for the project's lock, so a
  // removal that finished while it waited was merged anyway, from a folder that no longer existed.
  test('High: a worktree removed while the approval waited for the lock is refused and merges nothing', async () => {
    const { withProjectLock } = await import('../modules/worktrees/lock');
    const { session, asked } = await askedForMerge();
    const before = await tip('refs/heads/main');
    const approving = Promise.withResolvers<{ status: number; error: string }>();
    await withProjectLock(world.project, async () => {
      void approve(asked).then(approving.resolve, approving.reject);
      await Bun.sleep(300);
      const { default: Worktree } = await import('../database/models/Worktree');
      await Worktree.update(
        { status: 'removed', removedAt: new Date(), removalReason: 'removed' },
        { where: { sessionId: session.sessionId } },
      );
    });
    expect(await approving.promise).toEqual({
      status: 409,
      error: expect.stringContaining('has been removed since'),
    });
    expect(await tip('refs/heads/main')).toBe(before);
  });

  // Bug caught: an approval after the default branch was switched merging into the wrong branch,
  // or a refused approval leaving no way to ask again.
  test('High: a default branch switched since the request refuses it, which stays pending for a retry', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const { head, asked } = await askedForMerge();
    await git(world.repo, ['--git-dir', world.repo, 'branch', 'trunk', 'refs/heads/main']);
    await repoGit.setLocalDefault(world.repo, 'trunk');
    expect(await approve(asked)).toEqual({
      status: 409,
      error: expect.stringContaining('default branch is now trunk'),
    });
    expect(await tip('refs/heads/main')).not.toBe(head);
    await repoGit.setLocalDefault(world.repo, 'main');
    expect((await approve(asked)).status).toBe(200);
    expect(await tip('refs/heads/main')).toBe(head);
  });

  // Bug caught: a retry after the branch had landed (an earlier attempt cut short) merging again
  // or failing, and a merged worktree left behind once its run had ended.
  test('High: a retry after the branch landed carries on to removing the worktree', async () => {
    const { session, head, asked } = await askedForMerge();
    await git(world.repo, ['--git-dir', world.repo, 'update-ref', 'refs/heads/main', head]);
    expect((await approve(asked)).status).toBe(200);
    const row = await rowOfSession(session.sessionId);
    expect([row?.removedAt === null, row?.mergedAt === null]).toEqual([false, false]);
    expect(await tip('refs/heads/main')).toBe(head);
  });

  // Bug caught: a branch with no common history with the default branch refused with git's generic
  // text, so the agent was left with no reason.
  test('High: a branch with unrelated history is refused with the reason and merges nothing', async () => {
    await setApproval('auto');
    const orphan = await git(world.repo, [
      '--git-dir',
      world.repo,
      'commit-tree',
      '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      '-m',
      'Unrelated',
    ]);
    await git(world.repo, ['--git-dir', world.repo, 'branch', 'imported/unrelated', orphan]);
    const session = await caller();
    const made = await session.call('mcp__hub__worktree_create', { branch: 'imported/unrelated' });
    expect(made.error).toBe(false);
    const before = await tip('refs/heads/main');
    const refused = await session.call('mcp__hub__git_merge');
    expect([refused.error, refused.text]).toEqual([
      true,
      expect.stringContaining('shares no commit history with main'),
    ]);
    expect(await tip('refs/heads/main')).toBe(before);
    await endRun(session.sessionId);
  });
});

describe('git_sync with a base in a project with no GitHub repository', () => {
  // Bug caught: another branch of the hub's repository accepted as the base, so the worktree's
  // base (where git_merge lands its work) moves off the default branch. Tier: Medium.
  test('only the default branch is accepted as base', async () => {
    const { session } = await committed('agent/stacked', 'two\n');
    await git(world.repo, ['--git-dir', world.repo, 'branch', 'other', 'refs/heads/main']);
    const refused = await session.call('mcp__hub__git_sync', { base: 'other' });
    expect([refused.error, refused.text.includes('only base is the default branch main')]).toEqual([
      true,
      true,
    ]);
    const named = await session.call('mcp__hub__git_sync', { base: 'main' });
    expect([named.error, named.text.includes('base changed')]).toEqual([false, false]);
  });
});

describe('a branch whose worktree folder is gone in a project with no GitHub repository', () => {
  test('High: a stale registration does not refuse the branch to a new session', async () => {
    const { session, path } = await committed('agent/stale-hub', 'two\n');
    await endRun(session.sessionId);
    await rm(path, { recursive: true, force: true });
    const { default: Worktree } = await import('../database/models/Worktree');
    await Worktree.update(
      { status: 'removed', removedAt: new Date(), removalReason: 'removed' },
      { where: { sessionId: session.sessionId } },
    );
    expect(
      await git(world.repo, ['--git-dir', world.repo, 'worktree', 'list', '--porcelain']),
    ).toContain('prunable');
    const next = await caller();
    const made = await next.call('mcp__hub__worktree_create', { branch: 'agent/stale-hub' });
    expect([made.error, made.text]).toEqual([false, expect.stringContaining('agent/stale-hub')]);
    expect((await next.call('mcp__hub__git_sync')).error).toBe(false);
    await endRun(next.sessionId);
  });
});

describe('giving a project with no GitHub repository one', () => {
  const OWNER = 'octo';
  let remotes = 0;

  type Shape = 'empty' | 'unrelated' | 'ahead' | 'behind' | 'diverged';

  // A repository the fixture GitHub serves as https://github.com/octo/<name>: empty, with history
  // of its own, or a clone of the project's hub repository with a commit on one side or both.
  const remoteOf = async (shape: Shape): Promise<{ url: string; dir: string; slug: string }> => {
    remotes += 1;
    const name = `attach${remotes}`;
    const dir = join(h.fixtureRoot, OWNER, `${name}.git`);
    await mkdir(join(h.fixtureRoot, OWNER), { recursive: true });
    if (shape === 'empty') {
      await git(h.fixtureRoot, ['init', '--quiet', '--bare', '--initial-branch=main', dir]);
    } else if (shape === 'unrelated') {
      await h.fixtureRepo(OWNER, name);
    } else {
      await git(h.fixtureRoot, ['clone', '--quiet', world.repo, dir]);
      if (shape !== 'behind') await commitFiles(dir, { 'remote.txt': 'remote\n' });
      if (shape !== 'ahead') await commitToBranch(world.repo, 'main', { 'local.txt': 'local\n' });
    }
    return { url: `https://github.com/${OWNER}/${name}`, dir, slug: `${OWNER}/${name}` };
  };

  const attach = async (as: number, githubUrl: string): ReturnType<Harness['api']> =>
    h.api(as, 'PUT', `/api/v1/projects/${world.project}/github`, { githubUrl });

  const githubUrlOf = async (): Promise<string | null> => {
    const { default: Project } = await import('../database/models/Project');
    return (await Project.findByPk(world.project))?.githubUrl ?? null;
  };

  const remoteRefs = async (): Promise<number> => {
    const { repoGit } = await import('../modules/git/repoGit');
    return (await repoGit.refsUnder(world.repo, 'refs/remotes/origin/')).size;
  };

  // the empty repository a row attached, to check nothing was pushed to it
  let empty = '';

  interface Expected {
    status: number;
    says: string;
    // the githubUrl the row holds afterwards: 'asked' for the URL the call named
    after: 'asked' | 'first' | null;
    // a file the shared folder holds afterwards, or lacks ('!name')
    file?: string;
  }

  // Bug caught (each row): an address that is not GitHub's, or that carries a token, stored or
  // echoed back; another user's project attached; an empty repository pushed to at attach time, or
  // the hub's branch moved; a repository already holding the project's history not followed by the
  // shared folder; unrelated, diverged or behind histories attached anyway (one side stranded, or
  // merged or rewritten); a failed attach leaving GitHub's refs or a githubUrl behind, so the project
  // is neither local nor GitHub; the same URL again not answered as done; a project re-pointed.
  // Tier: High.
  test.each<[string, () => Promise<{ as: number; url: string; first?: string }>, Expected]>([
    [
      'a host that is not github.com',
      async () => ({ as: world.user, url: 'https://gitlab.com/octo/notes' }),
      { status: 400, says: 'https://github.com/owner/repo', after: null },
    ],
    [
      'an address carrying a token',
      async () => ({ as: world.user, url: 'https://x-access-token:ghp_planted@github.com/octo/x' }),
      { status: 400, says: 'https://github.com/owner/repo', after: null },
    ],
    [
      "another user's project",
      async () => ({ as: await h.newUser(), url: (await remoteOf('empty')).url }),
      { status: 404, says: 'No such project', after: null },
    ],
    [
      'an empty repository, which is not pushed to',
      async () => {
        const { url, dir } = await remoteOf('empty');
        empty = dir;
        return { as: world.user, url };
      },
      { status: 200, says: '', after: 'asked' },
    ],
    [
      'a repository whose default branch holds this history and more',
      async () => ({ as: world.user, url: (await remoteOf('ahead')).url }),
      { status: 200, says: '', after: 'asked', file: 'remote.txt' },
    ],
    [
      'a repository with history of its own',
      async () => ({ as: world.user, url: (await remoteOf('unrelated')).url }),
      { status: 409, says: 'shares no commit', after: null, file: '!README.md' },
    ],
    [
      'a repository behind this project',
      async () => ({ as: world.user, url: (await remoteOf('behind')).url }),
      { status: 409, says: '1 commit behind', after: null },
    ],
    [
      'a repository gone separate ways',
      async () => ({ as: world.user, url: (await remoteOf('diverged')).url }),
      { status: 409, says: 'gone separate ways', after: null, file: '!remote.txt' },
    ],
    [
      'a repository GitHub will not serve',
      async () => ({ as: world.user, url: `https://github.com/${OWNER}/missing` }),
      { status: 409, says: 'did not let the hub fetch', after: null },
    ],
    [
      'the same address again',
      async () => {
        const { url } = await remoteOf('empty');
        expect((await attach(world.user, url)).status).toBe(200);
        return { as: world.user, url: `${url}.git`, first: url };
      },
      { status: 200, says: '', after: 'first' },
    ],
    [
      'another address once attached',
      async () => {
        const { url } = await remoteOf('empty');
        expect((await attach(world.user, url)).status).toBe(200);
        return { as: world.user, url: (await remoteOf('ahead')).url, first: url };
      },
      { status: 409, says: 'already on GitHub', after: 'first', file: '!remote.txt' },
    ],
  ])('%s', async (_name, arrange, expected) => {
    empty = '';
    const { as, url, first } = await arrange();
    const before = await tip('refs/heads/main');
    const answer = await attach(as, url);
    expect([answer.status, answer.text.includes('ghp_planted')]).toEqual([expected.status, false]);
    if (expected.says !== '') expect(answer.text).toContain(expected.says);
    const after = { asked: url, first: first ?? null, none: null }[expected.after ?? 'none'];
    expect(await githubUrlOf()).toBe(after);
    if (expected.status === 200) expect(answer.json.githubUrl).toBe(after);
    // the hub's own branch is never moved, and a project left local holds nothing of GitHub's
    expect(await tip('refs/heads/main')).toBe(before);
    if (after === null) expect(await remoteRefs()).toBe(0);
    if (empty !== '') expect(await git(empty, ['for-each-ref'])).toBe('');
    const file = expected.file ?? '';
    if (file !== '') {
      const name = file.replace(/^!/, '');
      const there = await readFile(join(world.workspace, name), 'utf8').then(
        () => true,
        () => false,
      );
      expect([name, there]).toEqual([name, !file.startsWith('!')]);
    }
  });

  // Bug caught: the agent's request applied at once under 'auto' (it changes where the project's
  // code goes, so it always waits), never applied once approved, or a bad address filed as a
  // request. Tier: High.
  test('git_attach_github waits for the owner even under auto, and attaches once approved', async () => {
    await setApproval('auto');
    const { url } = await remoteOf('ahead');
    const session = await caller();
    const bad = await session.call('mcp__hub__git_attach_github', {
      url: 'https://x-access-token:ghp_planted@github.com/octo/x',
    });
    expect([bad.error, bad.text.includes('ghp_planted')]).toEqual([true, false]);
    const asked = await session.call('mcp__hub__git_attach_github', { url });
    expect(asked.text).toContain('Submitted as git request');
    expect(await githubUrlOf()).toBeNull();
    await endRun(session.sessionId);
    const approved = await h.api(
      world.user,
      'POST',
      `/api/v1/library-changes/${changeOf(asked.text)}/approve`,
    );
    expect([approved.status, await githubUrlOf()]).toEqual([200, url]);
    expect(await readFile(join(world.workspace, 'remote.txt'), 'utf8')).toBe('remote\n');
    await endRun(session.sessionId);
  });

  describe('once an empty repository is attached', () => {
    let remote = { url: '', dir: '', slug: '' };

    // the attach and GitHub's answers made here, so the test's second spends only the push
    beforeEach(async () => {
      remote = await remoteOf('empty');
      expect((await attach(world.user, remote.url)).status).toBe(200);
      api.route('GET', `/repos/${remote.slug}`, {
        body: {
          default_branch: 'main',
          allow_squash_merge: true,
          allow_merge_commit: false,
          allow_rebase_merge: false,
        },
      });
      await setApproval('auto');
    });

    // Bug caught: a project attached to an empty repository left with no way to publish its work
    // (no worktree base, or a push to a branch GitHub then makes the default), the first push
    // publishing the branch alone, or that push, which lands the project's main on GitHub's default
    // branch, running without the owner because every switch is off. Tier: High.
    test('a worktree starts from main, and the first push waits for the owner, then publishes main and the branch', async () => {
      const session = await caller();
      const made = await session.call('mcp__hub__worktree_create', { branch: 'feat/first' });
      expect([made.error, made.text]).toEqual([false, expect.stringContaining('from main')]);
      const asked = await session.call('mcp__hub__git_push');
      expect([asked.error, asked.text]).toEqual([
        false,
        expect.stringContaining('Submitted as git request'),
      ]);
      expect(await git(remote.dir, ['for-each-ref'])).toBe('');
      await endRun(session.sessionId);
      const approved = await h.api(
        world.user,
        'POST',
        `/api/v1/library-changes/${changeOf(asked.text)}/approve`,
      );
      expect(approved.status).toBe(200);
      const main = (await tip('refs/heads/main')) ?? '';
      const remoteTip = async (branch: string): Promise<string> =>
        git(remote.dir, ['rev-parse', `refs/heads/${branch}`]);
      expect([await remoteTip('main'), await remoteTip('feat/first')]).toEqual([main, main]);
      // GitHub's default branch is learned: an ordinary GitHub project from here
      expect(await tip('refs/remotes/origin/HEAD')).toBe(main);
      await endRun(session.sessionId);
    });

    // Bug caught: a base other than the unpublished default branch taken for a project whose main is
    // not on GitHub yet (the worktree would start from a branch GitHub does not have, or from
    // GitHub's empty default), for an agent's worktree_create and for the owner's Editor route alike;
    // a refusal that leaves a worktree row or a branch behind, or that does not say why. Naming main
    // itself stays allowed. Tier: High.
    test('a base other than main is refused, for an agent and for the owner, and leaves nothing', async () => {
      const { default: Worktree } = await import('../database/models/Worktree');
      const before = await Worktree.count({ where: { projectId: world.project } });
      const session = await caller();
      const agentRefused = await session.call('mcp__hub__worktree_create', {
        branch: 'feat/other-base',
        base: 'develop',
      });
      const ownerRefused = await h.api(
        world.user,
        'POST',
        `/api/v1/projects/${world.project}/worktrees`,
        { base: 'develop' },
      );
      const notPublished = "the project's main is not on GitHub yet";
      expect([agentRefused.error, agentRefused.text]).toEqual([
        true,
        expect.stringContaining(notPublished),
      ]);
      expect([ownerRefused.status, ownerRefused.json.error]).toEqual([
        409,
        expect.stringContaining(notPublished),
      ]);
      expect(await Worktree.count({ where: { projectId: world.project } })).toBe(before);
      expect(await tip('refs/heads/feat/other-base')).toBeNull();

      const ownerAllowed = await h.api(
        world.user,
        'POST',
        `/api/v1/projects/${world.project}/worktrees`,
        { base: 'main' },
      );
      expect([ownerAllowed.status, ownerAllowed.json.baseBranch]).toEqual([201, 'main']);
      // GitHub's default branch is not learned yet: the list names the hub's own main as the default
      const listed = await h.api(world.user, 'GET', '/api/v1/worktrees');
      expect(listed.json).toContainEqual(
        expect.objectContaining({ id: ownerAllowed.json.id, defaultBranch: 'main' }),
      );
      await endRun(session.sessionId);
    });
  });

  describe('once an empty repository is attached and GitHub gains history without main', () => {
    let remote = { url: '', dir: '', slug: '' };
    let main = '';
    let foreign = '';

    // GitHub's page makes a first commit of its own (an empty tree here, so nothing of the project's
    // is in it) before the first push, and the hub fetches as the reconcile pass does: done here, so
    // the test's second spends only the reads and the refusals
    beforeEach(async () => {
      remote = await remoteOf('empty');
      expect((await attach(world.user, remote.url)).status).toBe(200);
      api.route('GET', `/repos/${remote.slug}`, { body: { default_branch: 'main' } });
      await setApproval('auto');
      foreign = await git(remote.dir, [
        'commit-tree',
        '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
        '-m',
        'Initial commit',
      ]);
      await git(remote.dir, ['update-ref', 'refs/heads/main', foreign]);
      const { fetchProject } = await import('../modules/worktrees/fetch');
      expect(await fetchProject(world.user, world.project)).toBe(true);
      main = (await tip('refs/heads/main')) ?? '';
    });

    // Bug caught: GitHub gaining an unrelated commit (a README made on its page) before the first
    // push, and the next fetch then moving the shared folder onto it (the project's files gone from
    // it), new worktrees starting from it, or the push publishing over it: the attach refused that
    // history, and nothing judged it again once attached. Tier: High.
    test('the shared folder, a new worktree and the push stay on main and say why', async () => {
      expect(await readFile(join(world.workspace, 'shared.txt'), 'utf8')).toBe('one\n');
      const session = await caller();
      const made = await session.call('mcp__hub__worktree_create', { branch: 'feat/held' });
      expect([made.error, made.text]).toEqual([false, expect.stringContaining('shares no commit')]);
      const { default: Worktree } = await import('../database/models/Worktree');
      const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
      expect(row?.startSha).toBe(main);
      const pushed = await session.call('mcp__hub__git_push');
      expect([pushed.error, pushed.text]).toEqual([
        true,
        expect.stringContaining("has history that shares no commit with this project's main"),
      ]);
      expect(await git(remote.dir, ['rev-parse', 'refs/heads/main'])).toBe(foreign);
      await endRun(session.sessionId);
    });
  });
});

describe('a project made from an empty GitHub repository', () => {
  let remote = { dir: '', slug: '' };
  let repo = '';
  let projectId = 0;
  let remotes = 0;

  const emptyRemote = async (): Promise<{ dir: string; slug: string }> => {
    remotes += 1;
    const name = `fresh${remotes}`;
    const dir = join(h.fixtureRoot, 'octo', `${name}.git`);
    await mkdir(join(h.fixtureRoot, 'octo'), { recursive: true });
    await git(h.fixtureRoot, ['init', '--quiet', '--bare', '--initial-branch=main', dir]);
    return { dir, slug: `octo/${name}` };
  };

  const pointSessionsAt = async (id: number): Promise<void> => {
    const { repoPath } = await import('../modules/worktrees/paths');
    projectId = id;
    repo = repoPath(id);
    world.project = id;
    world.repo = repo;
    world.agent = await h.newAgent(world.user, {
      name: 'First committer',
      tools: [...TOOLS],
      projectIds: [id],
    });
    api.route('GET', `/repos/${remote.slug}`, { body: { default_branch: 'main' } });
    await setApproval('auto');
  };

  beforeEach(async () => {
    remote = await emptyRemote();
  });

  // Bug caught (card 796): a project made from an empty GitHub repository had no branch in the hub
  // and none on GitHub, so worktree_create refused ("The base branch main does not exist on
  // GitHub") and no agent could make the first commit. Tier: High (the first push publishes a
  // default branch to GitHub; it must still wait for the owner and never force).
  test('the clone is given a first commit, a worktree starts from it, and the first push publishes main then the branch after the owner approves', async () => {
    const { saveProject } = await import('../modules/projects/projects');
    const { default: Project } = await import('../database/models/Project');
    const created = await saveProject(world.user, {
      name: `Fresh ${remotes}`,
      githubUrl: `https://github.com/${remote.slug}`,
    });
    while ((await Project.findByPk(created.id))?.status === 'cloning') await Bun.sleep(5);
    expect((await Project.findByPk(created.id))?.status).toBe('ready');
    await pointSessionsAt(created.id);
    const { repoGit } = await import('../modules/git/repoGit');
    const start = await tip('refs/heads/main');
    expect(start).not.toBeNull();
    expect(await repoGit.tipOf(repo, 'refs/hub/unpublished')).toBe(start);
    expect(await git(remote.dir, ['for-each-ref'])).toBe('');

    const session = await caller();
    const made = await session.call('mcp__hub__worktree_create', { branch: 'feat/first' });
    expect([made.error, made.text]).toEqual([false, expect.stringContaining('from main')]);
    const { default: Worktree } = await import('../database/models/Worktree');
    const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
    await writeFile(join(row?.path ?? '', 'README.md'), 'first\n');
    const committedFirst = await session.call('mcp__hub__git_commit', {
      message: 'First',
      paths: ['README.md'],
    });
    expect([committedFirst.error, committedFirst.text]).toEqual([false, expect.anything()]);

    // the first push publishes the default branch, so it waits for the owner whatever the switches
    const asked = await session.call('mcp__hub__git_push');
    expect([asked.error, asked.text]).toEqual([
      false,
      expect.stringContaining('Submitted as git request'),
    ]);
    expect(await git(remote.dir, ['for-each-ref'])).toBe('');
    await endRun(session.sessionId);
    const approved = await h.api(
      world.user,
      'POST',
      `/api/v1/library-changes/${changeOf(asked.text)}/approve`,
    );
    expect(approved.status).toBe(200);
    const branchTip = (await tip('refs/heads/feat/first')) ?? '';
    expect(await git(remote.dir, ['rev-parse', 'refs/heads/main'])).toBe(start ?? '');
    expect(await git(remote.dir, ['rev-parse', 'refs/heads/feat/first'])).toBe(branchTip);
    expect(await repoGit.tipOf(repo, 'refs/hub/unpublished')).toBeNull();
    expect(await git(remote.dir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
    expect(projectId).toBe(created.id);
    await endRun(session.sessionId);
  });

  // Bug caught (card 796): a project already made from an empty repository (its clone left no
  // commit) stays unusable unless the worktree create itself gives it the start. Tier: High.
  test('a project already made from it, with no commit in the hub, is given the first commit by worktree_create', async () => {
    const { default: Project } = await import('../database/models/Project');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const workspacePath = newWorkspacePath();
    await mkdir(workspacePath, { recursive: true });
    const row = await Project.create({
      userId: world.user,
      name: `Old ${remotes}`,
      githubUrl: `https://github.com/${remote.slug}`,
      workspacePath,
      hubCheckout: true,
      status: 'ready',
    });
    await pointSessionsAt(row.id);
    const session = await caller();
    const made = await session.call('mcp__hub__worktree_create', { branch: 'feat/old' });
    expect([made.error, made.text]).toEqual([false, expect.stringContaining('from main')]);
    expect(await tip('refs/heads/main')).not.toBeNull();
    // a second session's worktree finds the start and makes no other
    const before = await tip('refs/heads/main');
    const other = await caller();
    expect((await other.call('mcp__hub__worktree_create', { branch: 'feat/two' })).error).toBe(
      false,
    );
    expect(await tip('refs/heads/main')).toBe(before);
    await endRun(session.sessionId);
    await endRun(other.sessionId);
  });
});

describe('a project made from an empty GitHub repository that gains history on GitHub', () => {
  // Bug caught (card 796): the hub's start on main kept a project on the hub's empty commit once the
  // owner put history on GitHub himself (a README, a push from elsewhere), so GitHub's history was
  // hidden from the shared folder and every new worktree, with no cure but emptying GitHub again.
  // Tier: High (which history the project follows).
  test('worktrees follow GitHub once it has history, and nothing of the start is published', async () => {
    const { saveProject } = await import('../modules/projects/projects');
    const { default: Project } = await import('../database/models/Project');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const name = `gains${crypto.randomUUID().slice(0, 8)}`;
    const dir = join(h.fixtureRoot, 'octo', `${name}.git`);
    await mkdir(join(h.fixtureRoot, 'octo'), { recursive: true });
    await git(h.fixtureRoot, ['init', '--quiet', '--bare', '--initial-branch=main', dir]);
    const slug = `octo/${name}`;
    const created = await saveProject(world.user, {
      name: `Gains ${name}`,
      githubUrl: `https://github.com/${slug}`,
    });
    while ((await Project.findByPk(created.id))?.status === 'cloning') await Bun.sleep(5);
    expect((await Project.findByPk(created.id))?.status).toBe('ready');
    world.project = created.id;
    world.repo = repoPath(created.id);
    world.agent = await h.newAgent(world.user, {
      name: 'Follower',
      tools: [...TOOLS],
      projectIds: [created.id],
    });
    api.route('GET', `/repos/${slug}`, { body: { default_branch: 'main' } });
    const start = await git(world.repo, ['rev-parse', 'refs/heads/main']);

    // the owner pushes history of his own to GitHub's main
    const elsewhere = await mkdtemp(join(tmpdir(), 'elsewhere-'));
    await git(elsewhere, ['init', '--quiet', '--initial-branch=main', '.']);
    await commitFiles(elsewhere, { 'README.md': 'owner\n' });
    await git(elsewhere, ['push', '--quiet', dir, 'HEAD:refs/heads/main']);
    const theirs = await git(dir, ['rev-parse', 'refs/heads/main']);

    const session = await caller();
    const made = await session.call('mcp__hub__worktree_create', { branch: 'feat/after' });
    expect([made.error, made.text]).toEqual([false, expect.stringContaining('from main')]);
    const { default: Worktree } = await import('../database/models/Worktree');
    const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
    expect(await readFile(join(row?.path ?? '', 'README.md'), 'utf8')).toBe('owner\n');
    expect(await git(dir, ['rev-parse', 'refs/heads/main'])).toBe(theirs);
    expect(theirs).not.toBe(start);
    await endRun(session.sessionId);
  });
});
