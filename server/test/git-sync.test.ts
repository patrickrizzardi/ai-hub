import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { everyGitApproval, startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';

/*
 * Bringing the base in and finishing what that starts, through the tools a session is served
 * (git_sync, git_commit, worktree_create, worktree_remove; sessions/hubGitLocal.ts), on real git
 * against a real git smart HTTP server (fakeGithub.ts); another contributor's commits reach the
 * hosted main beside the hub. The agent's turn is the only stub.
 *
 * One project and agent serve the file; each test has its own session, worktree, branch and
 * files, and reads only what changed on main after its worktree was made.
 *
 * High tier: what a commit may stage (conflict markers, a .gitmodules change, a FIFO swapped in)
 * and what a create or a removal may delete. Medium tier: the sync outcomes the agent acts on.
 */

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
  'mcp__hub__git_sync',
  'mcp__hub__worktree_status',
  'mcp__hub__git_diff',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

const OWNER = 'octo';
const NAME = 'sync';
const SLUG = `${OWNER}/${NAME}`;

let h: Harness;
let host: GitHost;
let api: FakeGithub;
let scratch: string;

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ runner, githubApi: api.url, gitRemote: host.url });
  scratch = await mkdtemp(join(tmpdir(), 'git-sync-'));
});

afterAll(async () => {
  // held runs stay unresolved: ending them would push session rows after the database closed
  await h.stop();
  await host.stop();
  await api.stop();
  await rm(scratch, { recursive: true, force: true });
});

spyOn(console, 'warn').mockImplementation(() => undefined);

interface World {
  user: number;
  account: number;
  agent: number;
  project: number;
}

// The file's one project, made by the first test that needs it rather than in beforeAll, whose 1
// second budget the harness already spends.
let made: Promise<World> | null = null;

const makeWorld = async (): Promise<World> => {
  const user = await h.newUser();
  const account = await h.newAccount(user);
  await h.newGitToken(user);
  await host.repo(OWNER, NAME);
  api.route('GET', `/repos/${SLUG}`, { body: { default_branch: 'main' } });
  api.route('GET', `/repos/${SLUG}/pulls`, { body: [] });
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  const project = (
    await Project.create({
      userId: user,
      name: NAME,
      githubUrl: `https://github.com/${SLUG}`,
      workspacePath,
      gitApprovals: everyGitApproval(true),
    })
  ).id;
  const agent = await h.newAgent(user, { name: 'Coder', tools: [...TOOLS], projectIds: [project] });
  return { user, account, agent, project };
};

interface Caller {
  sessionId: string;
  call: (tool: Tool, input?: Record<string, unknown>) => Promise<{ text: string; error: boolean }>;
}

const session = async (): Promise<Caller> => {
  made ??= makeWorld();
  const w = await made;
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
  const limits = hubToolLimits(await hubSettings());
  const ops = opsMadeElsewhere(
    { userId: w.user, sessionId, agentId: w.agent },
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
        text: result.content.map(({ text }) => text).join('\n'),
        error: result.isError === true,
      };
    },
  };
};

let tests = 0;

// A session with a worktree of its own on a fresh branch; `seed` files reach main first, so the
// worktree starts with them.
const worktree = async (
  seed: Record<string, string> = {},
): Promise<{ s: Caller; path: string; branch: string; n: number }> => {
  tests += 1;
  const n = tests;
  for (const [file, content] of Object.entries(seed)) await onMain(file, content);
  const s = await session();
  const branch = `agent/sync-${n}`;
  const created = await s.call('mcp__hub__worktree_create', { branch });
  expect(created.text).toContain('Created your worktree');
  return { s, path: await pathOf(s.sessionId), branch, n };
};

const pathOf = async (sessionId: string): Promise<string> => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const row = await Worktree.findOne({ where: { sessionId }, order: [['id', 'DESC']] });
  if (row === null) throw new Error('no worktree');
  return row.path;
};

// A commit on the hosted main, as another contributor would push it.
const onMain = async (file: string, content: string): Promise<void> => {
  const clone = await mkdtemp(join(scratch, 'c-'));
  await git(clone, ['clone', '--quiet', join(host.root, OWNER, `${NAME}.git`), 'c']);
  const work = join(clone, 'c');
  await mkdir(dirname(join(work, file)), { recursive: true });
  await writeFile(join(work, file), content);
  await git(work, ['add', '--', file]);
  await git(work, ['commit', '--quiet', '-m', `main: ${file}`]);
  await git(work, ['push', '--quiet', 'origin', 'main']);
};

// Work in a fresh clone of the hosted repository, as another contributor would, and push from it.
const onHost = async (steps: (work: string) => Promise<void>): Promise<void> => {
  const clone = await mkdtemp(join(scratch, 'h-'));
  await git(clone, ['clone', '--quiet', join(host.root, OWNER, `${NAME}.git`), 'c']);
  await steps(join(clone, 'c'));
};

// A branch on the hosted repository, from its main, holding one file.
const branchOnHost = async (branch: string, file: string, content: string): Promise<void> =>
  onHost(async (work) => {
    await git(work, ['checkout', '--quiet', '-b', branch]);
    await writeFile(join(work, file), content);
    await git(work, ['add', '--', file]);
    await git(work, ['commit', '--quiet', '-m', `${branch}: ${file}`]);
    await git(work, ['push', '--quiet', 'origin', branch]);
  });

const baseOf = async (sessionId: string): Promise<string> => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const row = await Worktree.findOne({ where: { sessionId }, order: [['id', 'DESC']] });
  if (row === null) throw new Error('no worktree');
  return row.baseBranch;
};

// git in the worktree as git itself records it, for reading what the hub did.
const inWorktree = async (path: string, args: Array<string>): Promise<string> => {
  const { repoPath } = await import('../modules/worktrees/paths');
  made ??= makeWorld();
  const { project } = await made;
  return git(path, [
    '--git-dir',
    join(repoPath(project), 'worktrees', basename(path)),
    '--work-tree',
    path,
    ...args,
  ]);
};

const parentsOfHead = async (path: string): Promise<number> =>
  (await inWorktree(path, ['rev-list', '--parents', '-n', '1', 'HEAD'])).split(' ').length - 1;

const commitAs = async (
  s: Caller,
  path: string,
  file: string,
  content: string,
): Promise<{ text: string; error: boolean }> => {
  await mkdir(dirname(join(path, file)), { recursive: true });
  await writeFile(join(path, file), content);
  return s.call('mcp__hub__git_commit', { message: `edit ${file}`, paths: [file] });
};

// A worktree mid-merge: `file` changed on both sides, and git_sync stopped at the conflict.
const conflicted = async (file: string): Promise<{ s: Caller; path: string; before: string }> => {
  const { s, path, n } = await worktree({ [file]: `base ${tests + 1}\n` });
  expect((await commitAs(s, path, file, `ours ${n}\n`)).error).toBe(false);
  await onMain(file, `theirs ${n}\n`);
  const before = await inWorktree(path, ['rev-parse', 'HEAD']);
  const synced = await s.call('mcp__hub__git_sync');
  expect(synced.text).toContain('hit conflicts');
  expect(synced.text).toContain(file);
  return { s, path, before };
};

describe('git_sync brings the base in', () => {
  // Bug caught: a branch with nothing of its own merged with a merge commit instead of moved to
  // the base, or the outcome misreported. Tier: Medium.
  test('a branch behind its base is fast-forwarded', async () => {
    const { s, path, n } = await worktree();
    await onMain(`ff-${n}.txt`, 'new on main\n');
    const synced = await s.call('mcp__hub__git_sync');
    expect(synced.text).toContain('was fast-forwarded to main');
    // no base named: the recorded base is brought in and stays
    expect(synced.text).not.toContain('base changed');
    expect([existsSync(join(path, `ff-${n}.txt`)), await parentsOfHead(path)]).toEqual([true, 1]);
  });

  // Bug caught: a branch with its own commit and the base's new one not merged, or merged
  // without a merge commit (losing which side is which). Tier: Medium.
  test('a branch apart from its base gets a merge commit', async () => {
    const { s, path, n } = await worktree();
    expect((await commitAs(s, path, `mine-${n}.txt`, 'mine\n')).error).toBe(false);
    await onMain(`theirs-${n}.txt`, 'theirs\n');
    const synced = await s.call('mcp__hub__git_sync');
    expect(synced.text).toContain('merged in, as a merge commit');
    expect([existsSync(join(path, `theirs-${n}.txt`)), await parentsOfHead(path)]).toEqual([
      true,
      2,
    ]);
  });

  // Bug caught: a commit taken while a conflicted file still holds its markers (pushing <<<<<<<
  // to GitHub), or the resolved commit not finishing the merge (MERGE_HEAD dropped, one parent).
  // Tier: High.
  test('a conflict: markers refused through git_commit; resolved, the commit finishes the merge', async () => {
    const file = `clash-${tests + 1}.txt`;
    const { s, path, before } = await conflicted(file);
    const refused = await s.call('mcp__hub__git_commit', { message: 'merge', paths: [file] });
    expect([refused.error, refused.text.includes('still has conflict markers')]).toEqual([
      true,
      true,
    ]);
    expect(await inWorktree(path, ['rev-parse', 'HEAD'])).toBe(before);
    await writeFile(join(path, file), 'both, resolved\n');
    const done = await s.call('mcp__hub__git_commit', { message: 'merge', paths: [file] });
    expect(done.text).toContain('finishing the merge');
    expect(await parentsOfHead(path)).toBe(2);
    expect((await s.call('mcp__hub__git_status')).text).not.toContain('merge from git_sync');
  });

  // Bug caught: a conflict under a folder the agent named slipping past the marker check, since
  // only an exact path counted as named. Tier: High.
  test.each([['src'], ['src/']])(
    'a conflicted file under a named folder (%s) is checked for markers',
    async (named) => {
      const file = `src/clash-${tests + 1}.ts`;
      const { s, path, before } = await conflicted(file);
      const refused = await s.call('mcp__hub__git_commit', { message: 'merge', paths: [named] });
      expect([refused.error, refused.text.includes('still has conflict markers')]).toEqual([
        true,
        true,
      ]);
      expect(await inWorktree(path, ['rev-parse', 'HEAD'])).toBe(before);
    },
  );

  // Bug caught: abort leaving the merge in progress or the branch moved. Tier: Medium.
  test('git_sync with abort backs out of the merge', async () => {
    const { s, path, before } = await conflicted(`abort-${tests + 1}.txt`);
    const aborted = await s.call('mcp__hub__git_sync', { abort: true });
    expect(aborted.text).toContain('Backed out of the merge');
    expect(await inWorktree(path, ['rev-parse', 'HEAD'])).toBe(before);
    const status = (await s.call('mcp__hub__git_status')).text;
    expect([status.includes('merge from git_sync'), status.includes('clean')]).toEqual([
      false,
      true,
    ]);
  });

  // Bug caught: a FIFO swapped in for a conflicted file blocking the marker check, and with it
  // the project's lock, so this and every later git call of the project hang. Tier: High.
  test('a FIFO in place of a conflicted file neither blocks the commit nor holds the lock', async () => {
    const file = `fifo-${tests + 1}.txt`;
    const { s, path } = await conflicted(file);
    await rm(join(path, file));
    expect(Bun.spawnSync(['mkfifo', join(path, file)]).exitCode).toBe(0);
    // git's refusal to stage a FIFO is logged on purpose
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await s.call('mcp__hub__git_commit', { message: 'merge', paths: [file] });
    } finally {
      quiet.mockRestore();
    }
    // the project's lock is free again: a later write of the project runs
    expect((await s.call('mcp__hub__git_sync', { abort: true })).text).toContain('Backed out');
  });
});

describe('a .gitmodules change is never committed', () => {
  // Bug caught: a .gitmodules the agent names committed, so a later clone or a reviewer's git
  // follows it into a submodule the agent chose. Tier: High (the sandbox boundary).
  test('named', async () => {
    const { s, path } = await worktree();
    const before = await inWorktree(path, ['rev-parse', 'HEAD']);
    const refused = await commitAs(s, path, '.gitmodules', '[submodule "x"]\n\tpath = x\n');
    expect([refused.error, refused.text.includes('nested git repository')]).toEqual([true, true]);
    expect(await inWorktree(path, ['rev-parse', 'HEAD'])).toBe(before);
  });

  // Bug caught: a tracked .gitmodules changed beside other work staged with it when the commit
  // names no paths. Tier: High (the sandbox boundary).
  test('unnamed, among the tracked changes a commit with no paths stages', async () => {
    const { s, path, n } = await worktree({ '.gitmodules': '', [`plain-${tests + 1}.txt`]: 'a\n' });
    const before = await inWorktree(path, ['rev-parse', 'HEAD']);
    await writeFile(join(path, '.gitmodules'), '[submodule "x"]\n\tpath = x\n\turl = ../x\n');
    await writeFile(join(path, `plain-${n}.txt`), 'b\n');
    const refused = await s.call('mcp__hub__git_commit', { message: 'all' });
    expect([refused.error, refused.text.includes('nested git repository')]).toEqual([true, true]);
    expect(await inWorktree(path, ['rev-parse', 'HEAD'])).toBe(before);
  });
});

describe('what a create or a removal may delete', () => {
  // Bug caught: a create whose read of a leftover local branch failed deleting that branch while
  // cleaning up, though nothing said its commits were on GitHub; or leaving its row live. Tier:
  // High (destructive cleanup).
  test('a create that cannot read the leftover branch keeps it and closes its row', async () => {
    // a first worktree makes the project's hub repository
    await worktree();
    made ??= makeWorld();
    const { project } = await made;
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath } = await import('../modules/worktrees/paths');
    const repoDir = repoPath(project);
    tests += 1;
    const branch = `agent/left-${tests}`;
    await git(repoDir, ['--git-dir', repoDir, 'branch', branch, 'refs/remotes/origin/main']);
    const tip = await repoGit.tipOf(repoDir, `refs/heads/${branch}`);
    const { GitError } = await import('../modules/git/errors');
    const real = repoGit.tipOf.bind(repoGit);
    let failed = false;
    const reading = spyOn(repoGit, 'tipOf').mockImplementation(async (dir, ref) => {
      if (!failed && ref === `refs/heads/${branch}`) {
        failed = true;
        throw new GitError('git could not do that in your worktree', 'worktreeFailed');
      }
      return real(dir, ref);
    });
    const s = await session();
    const quiet = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const answer = await s.call('mcp__hub__worktree_create', { branch });
      expect([answer.error, failed]).toEqual([true, true]);
    } finally {
      reading.mockRestore();
      quiet.mockRestore();
    }
    const { default: Worktree } = await import('../database/models/Worktree');
    const row = await Worktree.findOne({ where: { sessionId: s.sessionId } });
    expect([row?.status, row !== null && existsSync(row.path)]).toEqual(['removed', false]);
    expect(await repoGit.tipOf(repoDir, `refs/heads/${branch}`)).toBe(tip);
  });

  // Bug caught: a worktree whose changes are more than git's answer can carry read as holding
  // only what fit (or nothing), so worktree_remove deletes it without asking. Tier: High
  // (destructive cleanup).
  test('a status past its cap refuses the removal instead of reading it as clean', async () => {
    const { s, path } = await worktree();
    const { createRepoGit, repoGit } = await import('../modules/git/repoGit');
    const { run } = await import('../modules/git/git');
    // git's answer to status passed the hub's cap; every other git runs for real
    const overflowing = createRepoGit({
      runner: async (spec) =>
        spec.args[0] === 'status'
          ? {
              ok: false,
              exitCode: 0,
              timedOut: false,
              stdout: Buffer.alloc(0),
              overflowed: true,
              stderr: '',
            }
          : run(spec),
    });
    const status = spyOn(repoGit, 'status').mockImplementation(async (repoDir, at) =>
      overflowing.status(repoDir, at),
    );
    try {
      const removed = await s.call('mcp__hub__worktree_remove');
      expect([removed.error, removed.text.includes('more changes than the hub reads')]).toEqual([
        true,
        true,
      ]);
    } finally {
      status.mockRestore();
    }
    expect(existsSync(path)).toBe(true);
  });
});

describe('git_sync with a base branch', () => {
  // A worktree stacked on a feature branch with one commit of its own; the feature branch is then
  // squash-merged into main and deleted on GitHub, as a pull request's merge does.
  const squashMergedBase = async (): Promise<{
    s: Caller;
    path: string;
    n: number;
    feature: string;
  }> => {
    const n = tests + 1;
    tests += 1;
    const feature = `feat/stack-${n}`;
    await branchOnHost(feature, `feat-${n}.txt`, 'feature\n');
    const s = await session();
    const created = await s.call('mcp__hub__worktree_create', {
      branch: `agent/stack-${n}`,
      base: feature,
    });
    expect(created.text).toContain(`from ${feature}`);
    const path = await pathOf(s.sessionId);
    expect((await commitAs(s, path, `own-${n}.txt`, 'own\n')).error).toBe(false);
    await onHost(async (work) => {
      await git(work, ['merge', '--squash', '--quiet', `origin/${feature}`]);
      await git(work, ['commit', '--quiet', '-m', `squash ${feature}`]);
      await git(work, ['push', '--quiet', 'origin', 'main']);
      await git(work, ['push', '--quiet', 'origin', '--delete', feature]);
    });
    return { s, path, n, feature };
  };

  // Bug caught: a branch stacked on a squash-merged feature branch could not take main in, so its
  // pull request kept showing the feature's changes and pr_create kept targeting the deleted base;
  // or the call with no base failed with an error that did not say to name one. Tier: Medium.
  test('after the base was squash-merged and deleted, no base is refused, base main re-points it', async () => {
    const { s, path, n, feature } = await squashMergedBase();
    const before = await inWorktree(path, ['rev-parse', 'HEAD']);
    const refused = await s.call('mcp__hub__git_sync');
    expect([refused.error, refused.text.includes(`${feature} no longer exists on GitHub`)]).toEqual(
      [true, true],
    );
    expect(refused.text).toContain('base set to the branch to bring in');
    expect([await baseOf(s.sessionId), await inWorktree(path, ['rev-parse', 'HEAD'])]).toEqual([
      feature,
      before,
    ]);
    const synced = await s.call('mcp__hub__git_sync', { base: 'main' });
    expect(synced.text).toContain(`Your base changed from ${feature} to main`);
    expect(synced.text).toContain('merged in, as a merge commit');
    // what pr_create reads for its default base, and what the diff and status are judged against
    expect(await baseOf(s.sessionId)).toBe('main');
    expect((await s.call('mcp__hub__worktree_status')).text).toContain('Against main');
    const diff = (await s.call('mcp__hub__git_diff', { mode: 'base' })).text;
    expect([diff.includes(`own-${n}.txt`), diff.includes(`feat-${n}.txt`)]).toEqual([true, false]);
  });

  // Bug caught: a conflict from another branch not leaving the base re-pointed (a finished merge
  // then leaves the pull request on the old base), or an abort putting the old base back after the
  // agent asked for the new one. Tier: Medium.
  test('a conflict with another branch stops the merge with the base changed, and an abort keeps it', async () => {
    const file = `other-${tests + 1}.txt`;
    const { s, path, n } = await worktree({ [file]: 'base\n' });
    expect((await commitAs(s, path, file, 'ours\n')).error).toBe(false);
    const other = `other/branch-${n}`;
    await branchOnHost(other, file, 'theirs\n');
    const before = await inWorktree(path, ['rev-parse', 'HEAD']);
    const synced = await s.call('mcp__hub__git_sync', { base: other });
    expect(synced.text).toContain(`Your base changed from main to ${other}`);
    expect(synced.text).toContain('hit conflicts');
    expect(synced.text).toContain(`your base stays ${other}`);
    expect(await baseOf(s.sessionId)).toBe(other);
    expect((await s.call('mcp__hub__git_sync', { abort: true })).text).toContain('Backed out');
    expect([await inWorktree(path, ['rev-parse', 'HEAD']), await baseOf(s.sessionId)]).toEqual([
      before,
      other,
    ]);
  });

  // Bug caught: git_sync read its worktree row before it won the project lock, so a git_sync that
  // re-pointed the base while this one waited left this one merging, comparing and reporting the
  // old base. The lock is held here by the test; the row is re-pointed (as the other git_sync's
  // re-point would) once this call has read it and is waiting. Tier: Medium.
  test('a base re-pointed while the call waits for the project lock is the one brought in', async () => {
    const { s, path, n } = await worktree();
    const other = `other/queued-${n}`;
    await branchOnHost(other, `queued-${n}.txt`, 'queued\n');
    const { default: Worktree } = await import('../database/models/Worktree');
    const { withProjectLock } = await import('../modules/worktrees/lock');
    const { default: Session } = await import('../database/models/Session');
    const owner = await Session.findByPk(s.sessionId);
    if (owner === null || owner.projectId === null) throw new Error('no session project');
    const projectId = owner.projectId;
    // an observer on the model, changing nothing: says when the call has read its worktree row
    let rowRead = (): void => undefined;
    const read = new Promise<void>((resolve) => {
      rowRead = resolve;
    });
    const hookName = `git-sync-row-read-${n}`;
    const waiting = withProjectLock(projectId, async () => {
      Worktree.addHook('afterFind', hookName, () => rowRead());
      const call = s.call('mcp__hub__git_sync');
      await read;
      Worktree.removeHook('afterFind', hookName);
      await Worktree.update({ baseBranch: other }, { where: { sessionId: s.sessionId } });
      // handed back in an object: the call needs this lock, so the holder must not wait for it
      return { call };
    });
    const synced = await (await waiting).call;
    expect(synced.error).toBe(false);
    expect(synced.text).toContain(`was fast-forwarded to ${other}`);
    expect([existsSync(join(path, `queued-${n}.txt`)), await baseOf(s.sessionId)]).toEqual([
      true,
      other,
    ]);
  });

  // Bug caught: a base that is missing, the worktree's own branch or not a branch name reaching
  // the merge (an obscure git error, or a merge of the branch into itself) or moving the recorded
  // base before it was checked. Tier: Medium.
  test.each([
    ['a branch that does not exist on GitHub', 'no/such-branch', 'no/such-branch does not exist'],
    ['a name that is not a branch name', 'a..b', 'not a branch name'],
    ["the worktree's own branch", '$own', "this worktree's own branch"],
  ])('%s is refused and nothing changes', async (_what, given, expected) => {
    const { s, path, branch } = await worktree();
    const before = await inWorktree(path, ['rev-parse', 'HEAD']);
    const refused = await s.call('mcp__hub__git_sync', { base: given === '$own' ? branch : given });
    expect([refused.error, refused.text.includes(expected)]).toEqual([true, true]);
    expect([await baseOf(s.sessionId), await inWorktree(path, ['rev-parse', 'HEAD'])]).toEqual([
      'main',
      before,
    ]);
  });
});
