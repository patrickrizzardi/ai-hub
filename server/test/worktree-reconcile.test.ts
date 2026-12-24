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
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Op } from 'sequelize';
import type { startTurn } from '../modules/claude/execute';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';
import { deliverSigned, settleDeliveries, until } from './webhookDelivery';

/*
 * What decides that a worktree's folder may be deleted (modules/worktrees/paths.ts and
 * reconcile.ts): the path guards every removal and mount asks, the triggers that make the reconcile
 * pass remove a worktree, and the sweep of folders and repositories no live row names. Run against
 * real repositories, a real git smart HTTP server and a fake GitHub REST API (fakeGithub.ts), with
 * a real database. The one thing replaced is the agent's turn, a stub that stays running until it
 * is released, for the session that is mid-turn.
 *
 * High tier throughout (destructive cleanup): a guard or trigger that is wrong deletes a session's
 * work or a folder outside the worktrees root.
 */

const OWNER = 'octo';
const SLUG = `${OWNER}/shop`;
const DAY_MS = 86_400_000;

// A turn stays running until released (or cancelled), as a run calling a tool does.
const releases = new Map<string, () => void>();

const runner: typeof startTurn = (_prompt, session) => {
  const ended = Promise.withResolvers<boolean>();
  releases.set(session.id, () => {
    ended.resolve(false);
  });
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

let h: Harness;
let host: GitHost;
let api: FakeGithub;
const world = { user: 0, agent: 0, account: 0, project: 0, bare: '' };

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ runner, githubApi: api.url, gitRemote: host.url });
});

afterAll(async () => {
  for (const release of releases.values()) release();
  await h.stop();
  await host.stop();
  await api.stop();
});

// The worktrees a test left live are marked removed once it ends, folders kept: reconcileAll judges
// every live row in the database, so without this a later test's pass also reconciles every
// earlier test's worktrees (about 190 gits by the sweep test). Except the rows a describe keeps on
// purpose (keptLive), so the sweep test can show a live row it did not make survives its pass.
const keptLive = new Set<number>();
afterEach(async () => {
  const { default: Worktree } = await import('../database/models/Worktree');
  const { liveWorktreeStatuses } = await import('../../shared/validation/Worktree');
  await Worktree.update(
    { status: 'removed', removedAt: new Date(), attention: null },
    {
      where: {
        status: [...liveWorktreeStatuses],
        ...(keptLive.size === 0 ? {} : { id: { [Op.notIn]: [...keptLive] } }),
      },
    },
  );
});

// keeps the console quiet where the sweep logs what it removes
spyOn(console, 'warn').mockImplementation(() => undefined);

// The world the tests share, made by the first test that needs it rather than in beforeAll.
let seeded: Promise<void> | null = null;

const seed = async (): Promise<void> => {
  world.bare = await host.repo(OWNER, 'shop');
  api.route('GET', `/repos/${SLUG}`, {
    body: { default_branch: 'main', allow_squash_merge: true },
  });
  api.route('GET', `/repos/${SLUG}/pulls`, { body: [] });
  world.user = await h.newUser();
  world.account = await h.newAccount(world.user);
  await h.newGitToken(world.user);
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  world.project = (
    await Project.create({
      userId: world.user,
      name: 'Shop',
      githubUrl: `https://github.com/${SLUG}`,
      workspacePath,
    })
  ).id;
  world.agent = await h.newAgent(world.user, { name: 'Coder', projectIds: [world.project] });
};

// A new session of the world's agent, with a worktree on `branch` made by the hub's own create.
const worktreeOn = async (
  branch: string,
  projectId?: number,
): Promise<{ sessionId: string; row: import('../database/models/Worktree').default }> => {
  seeded ??= seed();
  await seeded;
  const { default: Session } = await import('../database/models/Session');
  const { createWorktree } = await import('../modules/worktrees/lifecycle');
  const { gitProjectOf } = await import('../modules/worktrees/project');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: world.account,
    userId: world.user,
    agentId: world.agent,
    projectId: projectId ?? world.project,
  });
  await storeConversationMarker(sessionId);
  const row = await createWorktree({
    userId: world.user,
    sessionId,
    project: await gitProjectOf(world.user, projectId ?? world.project),
    branch,
    base: undefined,
  });
  return { sessionId, row };
};

// A project of the world's user with a repository of its own on the git host, for a test whose
// subject is per-project state (the fetch throttle, the busy set).
const ownProject = async (name: string): Promise<{ id: number; slug: string; bare: string }> => {
  seeded ??= seed();
  await seeded;
  const repo = `${name}-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `${OWNER}/${repo}`;
  const bare = await host.repo(OWNER, repo);
  api.route('GET', `/repos/${slug}`, {
    body: { default_branch: 'main', allow_squash_merge: true },
  });
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  const { id } = await Project.create({
    userId: world.user,
    name: repo,
    githubUrl: `https://github.com/${slug}`,
    workspacePath,
  });
  return { id, slug, bare };
};

const ageSession = async (sessionId: string, ms: number): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(
    `UPDATE "sessions" SET "retired" = true, "updatedAt" = $1 WHERE "id" = $2`,
    { bind: [new Date(Date.now() - ms), sessionId] },
  );
};

type Row = import('../database/models/Worktree').default;

const old = new Date(Date.now() - 20 * 60_000);

describe('the path guards', () => {
  const uuid = (): string => crypto.randomUUID();

  // Bug caught: a removal or a mount let through for the root itself, the repositories' folder, a
  // path that resolves outside the root, a nested or non-uuid folder, or the root's parent.
  test.each([
    ['the root itself', (root: string): string => root, false],
    ['the root with a trailing slash', (root: string): string => `${root}/`, false],
    ['a uuid child', (root: string): string => join(root, uuid()), true],
    [
      'a uuid child with a trailing slash',
      (root: string): string => `${join(root, uuid())}/`,
      true,
    ],
    ['the repositories folder', (root: string): string => join(root, '.repos'), false],
    ['a repository', (root: string): string => join(root, '.repos', '1.git'), false],
    ['.. back to a uuid child', (root: string): string => `${root}/${uuid()}/../${uuid()}`, true],
    ['.. out of the root', (root: string): string => `${root}/../${uuid()}`, false],
    [
      '.. through a folder up and out',
      (root: string): string => `${root}/x/../../${uuid()}`,
      false,
    ],
    ['a child not named by a uuid', (root: string): string => join(root, 'notes'), false],
    ['a nested uuid', (root: string): string => join(root, uuid(), uuid()), false],
    ['an uppercase uuid', (root: string): string => join(root, uuid().toUpperCase()), false],
    ['a relative uuid', (): string => uuid(), false],
  ])('isWorktreePath: %s', async (_name, pathOf, admitted) => {
    const { isWorktreePath } = await import('../modules/worktrees/paths');
    expect(isWorktreePath(pathOf(h.worktreeRoot))).toBe(admitted);
  });

  // Bug caught: a repository mount or removal let through for a path that is not one project's
  // bare repository directly under WORKTREES_ROOT/.repos.
  test.each([
    ['a project repository', (root: string): string => join(root, '.repos', '7.git'), true],
    ['with a trailing slash', (root: string): string => `${join(root, '.repos', '7.git')}/`, true],
    ['.. back into .repos', (root: string): string => `${root}/.repos/x/../7.git`, true],
    ['project 0', (root: string): string => join(root, '.repos', '0.git'), false],
    ['a leading zero', (root: string): string => join(root, '.repos', '07.git'), false],
    ['no .git suffix', (root: string): string => join(root, '.repos', '7'), false],
    ['nested in .repos', (root: string): string => join(root, '.repos', 'x', '7.git'), false],
    ['beside .repos', (root: string): string => join(root, '7.git'), false],
    ['.repos itself', (root: string): string => join(root, '.repos'), false],
    [
      'a 20-digit id',
      (root: string): string => join(root, '.repos', `${'1'.repeat(20)}.git`),
      false,
    ],
    [
      'inside a repository',
      (root: string): string => join(root, '.repos', '7.git', 'hooks'),
      false,
    ],
  ])('isRepoPath: %s', async (_name, pathOf, admitted) => {
    const { isRepoPath } = await import('../modules/worktrees/paths');
    expect(isRepoPath(pathOf(h.worktreeRoot))).toBe(admitted);
  });

  // Bug caught: WORKTREES_ROOT accepted at the filesystem root, or overlapping HOME (whose .claude
  // a sandbox reads) or PROJECTS_ROOT (which agents write), in either direction; or a trailing
  // slash or a .. making the same root compare as a different one.
  test.each([
    ['the filesystem root', (): string => '/', 'filesystem root'],
    ['HOME', (): string => homedir(), 'under HOME'],
    ['under HOME', (): string => join(homedir(), 'worktrees'), 'under HOME'],
    ['above HOME', (): string => dirname(homedir()), 'under HOME'],
    ['PROJECTS_ROOT', (): string => h.workspaceRoot, 'under PROJECTS_ROOT'],
    ['under PROJECTS_ROOT', (): string => join(h.workspaceRoot, 'w'), 'under PROJECTS_ROOT'],
    ['above PROJECTS_ROOT', (): string => dirname(h.workspaceRoot), 'under PROJECTS_ROOT'],
    ['a trailing slash', (): string => `${h.worktreeRoot}/`, null],
    ['a .. back to it', (): string => `${h.worktreeRoot}/x/..`, null],
  ])('worktreesRoot: %s', async (_name, rootOf, refusal) => {
    const { worktreesRoot } = await import('../modules/worktrees/paths');
    const before = Bun.env['WORKTREES_ROOT'];
    Bun.env['WORKTREES_ROOT'] = rootOf();
    try {
      if (refusal === null) expect(worktreesRoot()).toBe(h.worktreeRoot);
      else expect(() => worktreesRoot()).toThrow(refusal);
    } finally {
      Bun.env['WORKTREES_ROOT'] = before;
    }
  });
});

describe('what makes the reconcile pass remove a worktree', () => {
  interface Case {
    // the branch exists on GitHub before the create, so the hub counts it as pushed
    onGithub: boolean;
    deletedOnGithub: boolean;
    // the session retired and idle this many days (less lessMs milliseconds), or live
    retiredDays: number | null;
    lessMs?: number;
    idleDays: number | undefined;
    midTurn: boolean;
    // an uncommitted file in the worktree
    unsaved: boolean;
  }
  const live = {
    onGithub: false,
    deletedOnGithub: false,
    retiredDays: null,
    midTurn: false,
    unsaved: false,
  };

  // Bug caught: a worktree whose branch was deleted on GitHub kept forever, or one never pushed
  // read as deleted; a retired session's worktree removed before worktreeIdleDays or never; 0 not
  // turning idle removal off; a worktree removed, or marked for the owner, under a session that is
  // mid-turn in it; the idle limit off by one at its exact boundary (idle exactly 7 days is past it).
  // The clock is held still from the ageing on, so "exactly" means to the millisecond. The cases that
  // stay active hold an unsaved file: every session here is idle over an hour, so a clean worktree
  // would go by the finished-session rule (next describe), and with unsaved work this rule firing
  // wrongly would show as needsAttention.
  test.each<[string, Case, string]>([
    [
      'its branch deleted on GitHub',
      { ...live, onGithub: true, deletedOnGithub: true, idleDays: undefined },
      'removed',
    ],
    ['its branch still on GitHub', { ...live, onGithub: true, idleDays: undefined }, 'active'],
    ['a live session, never pushed', { ...live, idleDays: undefined }, 'active'],
    [
      'retired and idle past the default 7 days',
      { ...live, retiredDays: 8, idleDays: undefined },
      'abandoned',
    ],
    [
      'retired, idle less than the default 7 days',
      { ...live, retiredDays: 6, idleDays: undefined, unsaved: true },
      'active',
    ],
    [
      'retired and idle exactly the default 7 days',
      { ...live, retiredDays: 7, idleDays: undefined },
      'abandoned',
    ],
    [
      'retired and idle 7 days less a millisecond',
      { ...live, retiredDays: 7, lessMs: 1, idleDays: undefined, unsaved: true },
      'active',
    ],
    ['retired and idle past a set 2 days', { ...live, retiredDays: 3, idleDays: 2 }, 'abandoned'],
    [
      'retired and idle, with idle removal off (0)',
      { ...live, retiredDays: 30, idleDays: 0, unsaved: true },
      'active',
    ],
    [
      'retired and idle, but mid-turn',
      { ...live, retiredDays: 30, idleDays: undefined, midTurn: true },
      'active',
    ],
    [
      'retired and idle, mid-turn, with unsaved work',
      { ...live, retiredDays: 30, idleDays: undefined, midTurn: true, unsaved: true },
      'active',
    ],
  ])('%s', async (_name, scenario, status) => {
    const branch = `trigger/${crypto.randomUUID().slice(0, 8)}`;
    seeded ??= seed();
    await seeded;
    if (scenario.onGithub) {
      await git(world.bare, ['update-ref', `refs/heads/${branch}`, 'refs/heads/main']);
    }
    const { sessionId, row } = await worktreeOn(branch);
    if (scenario.onGithub) expect(row.pushedSha).not.toBeNull();
    if (scenario.deletedOnGithub)
      await git(world.bare, ['update-ref', '-d', `refs/heads/${branch}`]);
    if (scenario.unsaved) await writeFile(join(row.path, 'draft.md'), 'not saved\n');
    if (scenario.midTurn) {
      const { dispatch } = await import('../modules/sessions/dispatch');
      await dispatch({
        userId: world.user,
        sessionId,
        text: 'work',
        skipRelevance: true,
        attach: () => () => undefined,
      });
    }
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    const { runningTurn } = await import('../modules/sessions/turns');
    const { updateHubSettings } = await import('../modules/settings/hubSettings');
    await updateHubSettings({ worktreeIdleDays: scenario.idleDays ?? null });
    setSystemTime(new Date());
    try {
      if (scenario.retiredDays !== null) {
        await ageSession(sessionId, scenario.retiredDays * DAY_MS - (scenario.lessMs ?? 0));
      }
      await reconcileWorktrees([row]);
    } finally {
      setSystemTime();
      await updateHubSettings({ worktreeIdleDays: null });
      const turn = runningTurn(sessionId);
      releases.get(sessionId)?.();
      await turn?.done.catch(() => undefined);
    }
    await row.reload();
    expect([row.status, row.attention, existsSync(row.path)]).toEqual([
      status,
      null,
      status === 'active',
    ]);
  });
});

describe('a finished session: its worktree goes after an hour when nothing in it would be lost', () => {
  interface Finished {
    // minutes since the session's last finished turn; the session is never retired
    idleMin: number;
    unpushedCommit: boolean;
    unsaved: boolean;
    midTurn: boolean;
  }
  const base = { idleMin: 61, unpushedCommit: false, unsaved: false, midTurn: false };

  // Tier: High (it deletes a folder and a branch). Bug caught, per case: (a) the finished worktrees of
  // live, never-retired sessions piling up, or their removal taking the session or its conversation
  // with it; (b) a worktree taken from a session that finished less than an hour ago; (c) a commit not
  // on GitHub deleted, or left flagged needsAttention (the pass would flag every worktree holding
  // work); (d) an uncommitted change deleted or flagged the same way; (e) a worktree removed under a
  // session with a run going.
  test.each<[string, Finished, string]>([
    ['idle over an hour, everything on GitHub', base, 'abandoned'],
    ['idle under an hour', { ...base, idleMin: 59 }, 'active'],
    ['idle over an hour, a commit not on GitHub', { ...base, unpushedCommit: true }, 'active'],
    ['idle over an hour, an uncommitted change', { ...base, unsaved: true }, 'active'],
    ['a run going', { ...base, midTurn: true }, 'active'],
  ])('%s', async (_name, scenario, status) => {
    const { default: Session } = await import('../database/models/Session');
    const { default: SessionMessage } = await import('../database/models/SessionMessage');
    const { sequelize } = await import('../database/models');
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    const { runningTurn } = await import('../modules/sessions/turns');
    const { sessionId, row } = await worktreeOn(`finished/${crypto.randomUUID().slice(0, 8)}`);
    await SessionMessage.create({ sessionId, subpath: '', type: 'user', payload: {} });
    if (scenario.unsaved) await writeFile(join(row.path, 'draft.md'), 'not saved\n');
    if (scenario.unpushedCommit) {
      await writeFile(join(row.path, 'work.ts'), 'export const w = 1;\n');
      await repoGit.commit(repoPath(world.project), row.path, {
        message: 'work',
        paths: ['work.ts'],
        trailers: [],
        by: { name: 'Coder', email: 'agent-1@noreply.ai-hub.invalid' },
      });
    }
    if (scenario.midTurn) {
      const { dispatch } = await import('../modules/sessions/dispatch');
      await dispatch({
        userId: world.user,
        sessionId,
        text: 'work',
        skipRelevance: true,
        attach: () => () => undefined,
      });
    }
    await sequelize.query(`UPDATE "sessions" SET "updatedAt" = $1 WHERE "id" = $2`, {
      bind: [new Date(Date.now() - scenario.idleMin * 60_000), sessionId],
    });
    try {
      await reconcileWorktrees([row]);
    } finally {
      const turn = runningTurn(sessionId);
      releases.get(sessionId)?.();
      await turn?.done.catch(() => undefined);
    }
    await row.reload();
    const sessions = await Session.count({ where: { id: sessionId } });
    const messages = await SessionMessage.count({ where: { sessionId } });
    expect([row.status, row.attention, existsSync(row.path), sessions, messages > 0]).toEqual([
      status,
      null,
      status === 'active',
      1,
      true,
    ]);
  });
});

describe('the sweep', () => {
  // A live worktree made outside the sweep test, kept past afterEach on purpose: the pass must
  // leave a live row it did not make alone, as it must a row another test leaked.
  let keptRow: import('../database/models/Worktree').default;
  beforeAll(async () => {
    keptRow = (await worktreeOn(`kept/${crypto.randomUUID().slice(0, 8)}`)).row;
    keptLive.add(keptRow.id);
  });
  afterAll(async () => {
    keptLive.delete(keptRow.id);
    await keptRow.update({ status: 'removed', removedAt: new Date(), attention: null });
  });

  // Bug caught: the sweep deleting a live worktree's folder, a folder younger than its grace period
  // (a create in flight), a folder the root guard does not admit, a live project's repository, or
  // a deleted project's repository younger than the grace period; or leaving behind a stray folder,
  // a removed worktree's folder or a deleted project's repository once they are old; or taking a
  // needsAttention worktree (held for the owner, still live) for an orphan, or deleting the folder
  // of a live row another test made (keptRow, aged like an orphan).
  test('reconcileAll removes exactly the orphans older than the grace period', async () => {
    const { default: Project } = await import('../database/models/Project');
    const { default: Worktree } = await import('../database/models/Worktree');
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { markAttention } = await import('../modules/worktrees/lifecycle');
    const { dispatch } = await import('../modules/sessions/dispatch');
    const { runningTurn } = await import('../modules/sessions/turns');
    const { row: liveRow } = await worktreeOn(`sweep/${crypto.randomUUID().slice(0, 8)}`);
    // held for the owner, its session mid-turn so the pass leaves it needsAttention for the sweep
    const held = await worktreeOn(`sweep/${crypto.randomUUID().slice(0, 8)}`);
    await markAttention(held.row, 'Held for the owner.');
    await dispatch({
      userId: world.user,
      sessionId: held.sessionId,
      text: 'work',
      skipRelevance: true,
      attach: () => () => undefined,
    });
    const folder = async (name: string, aged: boolean): Promise<string> => {
      const path = join(h.worktreeRoot, name);
      await mkdir(path, { recursive: true });
      if (aged) await utimes(path, old, old);
      return path;
    };
    const strayOld = await folder(crypto.randomUUID(), true);
    const strayYoung = await folder(crypto.randomUUID(), false);
    const notUuid = await folder(`notes-${crypto.randomUUID()}`, true);
    const removedOld = await folder(crypto.randomUUID(), true);
    await Worktree.create({
      userId: world.user,
      projectId: world.project,
      sessionId: null,
      branch: `gone/${crypto.randomUUID().slice(0, 8)}`,
      baseBranch: 'main',
      path: removedOld,
    }).then(async (made) => made.update({ status: 'removed', removedAt: new Date() }));
    const deletedProject = async (aged: boolean): Promise<string> => {
      const id = await h.newProject(world.user, `Gone ${crypto.randomUUID()}`);
      await Project.destroy({ where: { id } });
      await mkdir(repoPath(id), { recursive: true });
      if (aged) await utimes(repoPath(id), old, old);
      return repoPath(id);
    };
    const goneRepoOld = await deletedProject(true);
    const goneRepoYoung = await deletedProject(false);
    await utimes(liveRow.path, old, old);
    await utimes(held.row.path, old, old);
    await utimes(keptRow.path, old, old);
    await utimes(repoPath(world.project), old, old);
    try {
      await reconcileAll();
    } finally {
      const turn = runningTurn(held.sessionId);
      releases.get(held.sessionId)?.();
      await turn?.done.catch(() => undefined);
    }
    await held.row.reload();
    await keptRow.reload();
    expect({
      held: [held.row.status, existsSync(held.row.path)],
      live: existsSync(liveRow.path),
      kept: [keptRow.status, existsSync(keptRow.path)],
      liveRepo: existsSync(repoPath(world.project)),
      strayOld: existsSync(strayOld),
      strayYoung: existsSync(strayYoung),
      notUuid: existsSync(notUuid),
      removedOld: existsSync(removedOld),
      goneRepoOld: existsSync(goneRepoOld),
      goneRepoYoung: existsSync(goneRepoYoung),
    }).toEqual({
      held: ['needsAttention', true],
      live: true,
      kept: ['active', true],
      liveRepo: true,
      strayOld: false,
      strayYoung: true,
      notUuid: true,
      removedOld: false,
      goneRepoOld: false,
      goneRepoYoung: true,
    });
  });

  test("High: a removed worktree's old folder swept leaves no stale git registration, and its branch can be taken again", async () => {
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const { createWorktree } = await import('../modules/worktrees/lifecycle');
    const { gitProjectOf } = await import('../modules/worktrees/project');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { repoGit } = await import('../modules/git/repoGit');
    const branch = `swept/${crypto.randomUUID().slice(0, 8)}`;
    const { row } = await worktreeOn(branch);
    await row.update({ status: 'removed', removedAt: new Date(), removalReason: 'removed' });
    await utimes(row.path, old, old);
    await reconcileAll();
    expect(existsSync(row.path)).toBe(false);
    expect(await git(repoPath(world.project), ['worktree', 'list', '--porcelain'])).not.toContain(
      'prunable',
    );
    const { default: Session } = await import('../database/models/Session');
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: world.account,
      userId: world.user,
      agentId: world.agent,
      projectId: world.project,
    });
    await storeConversationMarker(sessionId);
    const again = await createWorktree({
      userId: world.user,
      sessionId,
      project: await gitProjectOf(world.user, world.project),
      branch,
      base: undefined,
    });
    expect(await repoGit.status(repoPath(world.project), again.path)).toMatchObject({
      entries: [],
    });
  });

  // Bug caught: the sweep judging an old folder's row and deleting the folder while git work of
  // its project is still in flight under the project's lock, so a folder that work leaves named by
  // a live row is deleted under it. Tier: High.
  //
  // A create cannot race the sweep this way: its folder is a new uuid, younger than the grace
  // period (the strayYoung case above). What the lock guards is work on a folder a row already
  // names; the test's own held work stands in for it, turning the row live before it lets go.
  test("git work in flight that leaves the folder's row live keeps the folder", async () => {
    const { default: Worktree } = await import('../database/models/Worktree');
    const { sequelize } = await import('../database/models');
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const { withProjectLock } = await import('../modules/worktrees/lock');
    seeded ??= seed();
    await seeded;
    // a project of its own with no live rows, so nothing else in the pass waits on its lock
    const projectId = await h.newProject(world.user, `Locked ${crypto.randomUUID()}`);
    const path = join(h.worktreeRoot, crypto.randomUUID());
    await mkdir(path);
    await utimes(path, old, old);
    const row = await Worktree.create({
      userId: world.user,
      projectId,
      sessionId: null,
      branch: 'locked',
      baseBranch: 'main',
      path,
    }).then(async (made) => made.update({ status: 'removed', removedAt: new Date() }));
    // only to know when the sweep has looked the folder up (the first query naming its path); what
    // is asserted is the folder
    const reached = Promise.withResolvers<void>();
    const realQuery = sequelize.query.bind(sequelize) as (...args: Array<unknown>) => unknown;
    const watch = spyOn(sequelize, 'query').mockImplementation(((...args: Array<unknown>) => {
      if (JSON.stringify(args[0]).includes(path)) reached.resolve();
      return realQuery(...args);
    }) as typeof sequelize.query);
    let keptWhileHeld = false;
    try {
      let pass: Promise<void> = Promise.resolve();
      await withProjectLock(projectId, async () => {
        pass = reconcileAll();
        await reached.promise;
        // one database round trip: a re-check and removal made without the lock are under way
        await realQuery('SELECT 1');
        keptWhileHeld = existsSync(path);
        await row.update({ status: 'active', removedAt: null });
      });
      await pass;
    } finally {
      watch.mockRestore();
      await row.update({ status: 'removed', removedAt: new Date() });
    }
    expect([keptWhileHeld, existsSync(path)]).toEqual([true, true]);
  });
});

describe('round two: a removal that cannot ask GitHub', () => {
  // Bug caught: a removal going ahead on a stale picture of GitHub when the fetch fails, deleting
  // commits GitHub may never have had; or a worktree with nothing of its own (nothing beyond its
  // base) trapped by the same rule. Tier: High.
  test('refuses work beyond the base, and removes a worktree with none', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const { repoPath } = await import('../modules/worktrees/paths');
    const { removeWorktree } = await import('../modules/worktrees/lifecycle');
    const { default: Secret } = await import('../database/models/Secret');
    const { TEST_GITHUB_TOKEN } = await import('./harness');
    const pushed = await worktreeOn(`nofetch/${crypto.randomUUID().slice(0, 8)}`);
    const bare = await worktreeOn(`nofetch/${crypto.randomUUID().slice(0, 8)}`);
    await writeFile(join(pushed.row.path, 'work.ts'), 'export const w = 1;\n');
    const sha = await repoGit.commit(repoPath(world.project), pushed.row.path, {
      message: 'work',
      paths: ['work.ts'],
      trailers: [],
      by: { name: 'Coder', email: 'agent-1@noreply.ai-hub.invalid' },
    });
    await repoGit.push(repoPath(world.project), {
      slug: SLUG,
      token: TEST_GITHUB_TOKEN,
      sha,
      branch: pushed.row.branch,
    });
    // GitHub cannot be asked: the user's token is gone
    await Secret.destroy({ where: { userId: world.user, kind: 'git' } });
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const refused = await removeWorktree(pushed.row, 'removed').then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      expect(refused).toContain('GitHub could not be asked');
      expect(existsSync(pushed.row.path)).toBe(true);
      expect((await removeWorktree(bare.row, 'removed')).status).toBe('removed');
    } finally {
      warn.mockRestore();
      await h.newGitToken(world.user);
    }
  });
});

describe('round two: what one pass costs, and what waits', () => {
  // Bug caught: every run's end fetching the whole project from GitHub (the throttle gone), or a
  // fetch older than a minute counted as fresh, so a branch deleted on GitHub is judged on an old
  // picture. Tier: High (what removals are judged on).
  test('a project is fetched at most once a minute, and again once a minute has passed', async () => {
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    const project = await ownProject('throttle');
    const { row } = await worktreeOn(`throttle/${crypto.randomUUID().slice(0, 8)}`, project.id);
    const fetches = (): number =>
      host.requests.filter(
        ({ method, path }) => method === 'GET' && path === `/${project.slug}.git/info/refs`,
      ).length;
    const before = fetches();
    const start = Date.now();
    const seen: Array<number> = [];
    try {
      for (const at of [0, 60_000, 60_001]) {
        setSystemTime(new Date(start + at));
        await reconcileWorktrees([row]);
        seen.push(fetches() - before);
      }
    } finally {
      setSystemTime();
    }
    expect(seen).toEqual([1, 1, 2]);
  });

  test('High: a signed push delivery fetches the project at once, and a repeat burst fetches it once more at most', async () => {
    await import('../modules/worktrees/reconcile');
    const project = await ownProject('pushed');
    await worktreeOn(`pushed/${crypto.randomUUID().slice(0, 8)}`, project.id);
    const fetches = (): number =>
      host.requests.filter(
        ({ method, path }) => method === 'GET' && path === `/${project.slug}.git/info/refs`,
      ).length;
    const before = fetches();
    const push = { ref: 'refs/heads/main', repository: { full_name: project.slug } };

    const answer = await deliverSigned(world.user, 'push', push);
    await deliverSigned(world.user, 'push', push);
    await deliverSigned(world.user, 'push', push);
    await until(() => fetches() > before, 8_000);
    await settleDeliveries();

    expect(answer).toEqual({ status: 202, handled: true });
    expect(fetches() - before).toBeLessThanOrEqual(2);
  });

  test('Medium: every pass asking GitHub about every never-pushed worktree with no pull request spends the owner’s hourly limit; it must cost no request', async () => {
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    const project = await ownProject('unpushed');
    const { row } = await worktreeOn(`unpushed/${crypto.randomUUID().slice(0, 8)}`, project.id);
    expect(row.pushedSha).toBeNull();
    expect(row.prNumber).toBeNull();
    const before = api.requests.filter(({ path }) =>
      path.startsWith(`/repos/${project.slug}/`),
    ).length;
    await reconcileWorktrees([row]);
    const after = api.requests.filter(({ path }) =>
      path.startsWith(`/repos/${project.slug}/`),
    ).length;
    await row.reload();
    expect(after).toBe(before);
    expect(row.status).toBe('active');
  });

  // Bug caught: rows of a project another reconcile is working on dropped instead of judged once it
  // is free, so a session's own reconcile at its run's end never happens while the timed pass is
  // on its project. Tier: High.
  test('rows of a busy project are judged right after the reconcile that holds it', async () => {
    const { reconcileWorktrees } = await import('../modules/worktrees/reconcile');
    const { withProjectLock } = await import('../modules/worktrees/lock');
    const project = await ownProject('busy');
    const branches = [0, 1].map(() => `busy/${crypto.randomUUID().slice(0, 8)}`);
    const rows = [];
    for (const branch of branches) {
      await git(project.bare, ['update-ref', `refs/heads/${branch}`, 'refs/heads/main']);
      rows.push((await worktreeOn(branch, project.id)).row);
    }
    for (const branch of branches) {
      await git(project.bare, ['update-ref', '-d', `refs/heads/${branch}`]);
    }
    const [one, two] = rows;
    if (one === undefined || two === undefined) throw new Error('no rows');
    let first: Promise<void> = Promise.resolve();
    let second: Promise<void> = Promise.resolve();
    // the project's lock held, so whichever pass took the project is still on it when the other,
    // whose rows wait, has returned
    await withProjectLock(project.id, async () => {
      first = reconcileWorktrees([one]);
      second = reconcileWorktrees([two]);
      await Promise.race([first, second]);
    });
    await Promise.all([first, second]);
    await one.reload();
    await two.reload();
    expect([one.status, two.status]).toEqual(['removed', 'removed']);
  });
});

describe('a verified project: the reconcile pass judges pull requests from the stored table', () => {
  const pullPayload = (
    slug: string,
    branch: string,
    number: number,
    extra: Record<string, unknown> = {},
  ): object => ({
    number,
    state: 'open',
    title: `Pull request ${number}`,
    draft: false,
    html_url: `https://github.com/${slug}/pull/${number}`,
    updated_at: new Date().toISOString(),
    merged_at: null,
    closed_at: null,
    labels: [],
    head: { sha: 'a'.repeat(40), ref: branch, repo: { full_name: slug } },
    base: { ref: 'main' },
    ...extra,
  });

  const endedPayload = (
    slug: string,
    branch: string,
    number: number,
    endedAt: string,
    merged: boolean,
    extra: Record<string, unknown> = {},
  ): object =>
    pullPayload(slug, branch, number, {
      state: 'closed',
      merged_at: merged ? endedAt : null,
      closed_at: endedAt,
      updated_at: endedAt,
      ...extra,
    });

  const deliverPull = async (
    slug: string,
    action: string,
    pull: object,
  ): ReturnType<typeof deliverSigned> =>
    deliverSigned(world.user, 'pull_request', {
      action,
      repository: { full_name: slug },
      pull_request: pull,
    });

  const pullRequestsAsked = (slug: string): number =>
    api.requests.filter(({ path }) => path.startsWith(`/repos/${slug}/pulls`)).length;

  const verifiedWorktree = async (
    name: string,
  ): Promise<{ project: { id: number; slug: string; bare: string }; branch: string; row: Row }> => {
    const project = await ownProject(name);
    const branch = `${name}/${crypto.randomUUID().slice(0, 8)}`;
    await git(project.bare, ['update-ref', `refs/heads/${branch}`, 'refs/heads/main']);
    const { row } = await worktreeOn(branch, project.id);
    expect(row.pushedSha).not.toBeNull();
    return { project, branch, row };
  };

  // The project stays verified for the whole test: a signed `closed` delivery makes the hub reconcile
  // the project by itself two seconds later, and that pass, not a call made here, is what judges the
  // row, so the flag must still be set whenever it runs.
  const whileVerified = async (projectId: number, work: () => Promise<void>): Promise<void> => {
    const { setWebhookVerified } = await import('../modules/githubEvents');
    setWebhookVerified(projectId, true);
    try {
      await work();
    } finally {
      setWebhookVerified(projectId, false);
    }
  };

  const untilRow = async (row: Row, done: () => boolean): Promise<void> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      await row.reload();
      if (done()) return;
      if (Date.now() > deadline) throw new Error('the pass did not judge the worktree in time');
      await Bun.sleep(100);
    }
  };

  test('High: a worktree whose merged pull request was delivered not being removed by the hub, or the pass asking GitHub for a pull request', async () => {
    const { project, branch, row } = await verifiedWorktree('stored-merged');
    await whileVerified(project.id, async () => {
      const asked = pullRequestsAsked(project.slug);
      const answer = await deliverPull(
        project.slug,
        'closed',
        endedPayload(project.slug, branch, 31, new Date().toISOString(), true),
      );
      expect(answer).toEqual({ status: 202, handled: true });
      await untilRow(row, () => row.status !== 'active');
      expect([row.status, row.mergedAt === null, pullRequestsAsked(project.slug) - asked]).toEqual([
        'merged',
        false,
        0,
      ]);
    });
  });

  test('High: a merge while another pull request stays open from the same branch removing the worktree, or not recording the open one', async () => {
    const { project, branch, row } = await verifiedWorktree('stored-sibling');
    await row.update({ prNumber: 36 });
    await whileVerified(project.id, async () => {
      await deliverPull(
        project.slug,
        'opened',
        pullPayload(project.slug, branch, 37, { base: { ref: 'release' } }),
      );
      await deliverPull(
        project.slug,
        'closed',
        endedPayload(project.slug, branch, 36, new Date().toISOString(), true),
      );
      await untilRow(row, () => row.prNumber === 37);
      expect([row.status, row.prNumber]).toEqual(['active', 37]);
    });
  });

  // Bug caught: the owner's "open a pull request" asking GitHub for the branch's pull request
  // although the stored table holds it, or opening a second one when GitHub's list lags. Tier:
  // High (a second pull request from one branch, written to GitHub with the owner's token).
  test('High: the owner opening a pull request of a verified project reading GitHub for the branch, or opening a second one', async () => {
    const project = await ownProject('stored-publish');
    const made = await h.api(world.user, 'POST', `/api/v1/projects/${project.id}/worktrees`, {});
    expect(made.status).toBe(201);
    const { id, path, branch } = made.json;
    await writeFile(join(path, 'owner.ts'), 'export const owner = 1;\n');
    await git(path, ['add', 'owner.ts']);
    await git(path, ['commit', '--quiet', '-m', 'Add owner.ts']);
    expect((await h.api(world.user, 'POST', `/api/v1/worktrees/${id}/push`)).status).toBe(200);
    await deliverPull(project.slug, 'opened', pullPayload(project.slug, branch, 51));
    await whileVerified(project.id, async () => {
      const asked = pullRequestsAsked(project.slug);
      const opened = await h.api(world.user, 'POST', `/api/v1/worktrees/${id}/pull-request`, {
        title: 'Owner work',
      });
      expect([opened.status, opened.json.number, opened.json.alreadyOpen]).toEqual([200, 51, true]);
      expect(pullRequestsAsked(project.slug) - asked).toBe(0);
    });
  });

  // Bug caught: a merge request naming a base with no open pull request, because the merge already
  // landed, finding no pull request (and answering "no pull request to merge") when only GitHub's
  // read of the merged one was missing, for a project whose table holds it. Tier: High.
  test('High: a merge request whose pull request already merged reading GitHub, not the stored table, for a verified project', async () => {
    const { project, branch, row } = await verifiedWorktree('stored-landed');
    const { pullToMerge } = await import('../modules/worktrees/pullToMerge');
    const { gitProjectOf } = await import('../modules/worktrees/project');
    await deliverPull(
      project.slug,
      'edited',
      endedPayload(project.slug, branch, 41, new Date().toISOString(), true),
    );
    await whileVerified(project.id, async () => {
      const found = await pullToMerge(
        { token: TEST_GITHUB_TOKEN, project: await gitProjectOf(world.user, project.id) },
        row,
        {
          name: 'Merge',
          action: 'prMerge',
          project: project.slug,
          projectId: project.id,
          worktreeId: row.id,
          branch,
          commit: null,
          base: 'main',
          title: null,
          content: null,
          method: null,
          deleteBranch: null,
          prNumber: null,
          draft: null,
          labels: [],
          detail: '',
        },
      );
      expect([found?.number, found?.merged]).toEqual([41, true]);
    });
  });

  const rowMadeAt = new Date('2026-06-01T00:00:00Z');
  const before = '2026-05-01T00:00:00Z';
  const after = '2026-07-01T00:00:00Z';

  // Bug caught: a merged pull request of an earlier use of the branch name removing the new
  // worktree on that name, or a pull request that ended while this worktree lived not counting as
  // its own (the table holds no creation time, so ownership reads the end time).
  test.each<
    [string, { prNumber: number | null; ended: string | null; merged: boolean }, boolean | null]
  >([
    ['ended before the worktree was made', { prNumber: null, ended: before, merged: true }, null],
    ['ended after the worktree was made', { prNumber: null, ended: after, merged: true }, true],
    ['ended before, but the row recorded it', { prNumber: 1, ended: before, merged: true }, true],
    [
      'closed unmerged after the worktree was made',
      { prNumber: null, ended: after, merged: false },
      false,
    ],
    ['still open', { prNumber: null, ended: null, merged: false }, false],
  ])(
    'High: a pull request %s judged the wrong worktree owner, or merged when it is not',
    async (_name, given, merged) => {
      const project = await ownProject('stored-owner');
      const branch = `owner/${crypto.randomUUID().slice(0, 8)}`;
      const number = 1;
      const payload =
        given.ended === null
          ? pullPayload(project.slug, branch, number)
          : endedPayload(project.slug, branch, number, given.ended, given.merged);
      await deliverPull(project.slug, given.ended === null ? 'opened' : 'closed', payload);
      const { gitProjectOf } = await import('../modules/worktrees/project');
      const { reconcilePullOf } = await import('../modules/worktrees/reconcilePulls');
      const github = {
        token: TEST_GITHUB_TOKEN,
        project: await gitProjectOf(world.user, project.id),
      };
      await whileVerified(project.id, async () => {
        const pull = await reconcilePullOf(github, {
          branch,
          prNumber: given.prNumber,
          createdAt: rowMadeAt,
        });
        expect(pull === null ? null : pull.merged).toBe(merged);
      });
    },
  );
});
