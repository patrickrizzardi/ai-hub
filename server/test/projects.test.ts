import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';

/*
 * The projects endpoints and the rules around them, through the real HTTP layer and a real
 * database (harness.ts). Run with the compose stack up: see the harness header.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const createProject = async (
  userId: number,
  body: { name: string; description?: string; githubUrl?: string },
) => {
  const res = await h.api(userId, 'POST', '/api/v1/projects', body);
  expect(res.status).toBe(201);
  return res.json as {
    id: number;
    workspacePath: string;
    githubUrl: string | null;
    name: string;
    description: string;
    status: string;
  };
};

const agentBody = (name: string, projectIds?: Array<number>) => ({
  name,
  definition: '',
  defaultModel: 'sonnet',
  defaultEffort: 'low',
  tools: [],
  ruleIds: [],
  runbookIds: [],
  roleIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  ...(projectIds === undefined ? {} : { projectIds }),
});

// The hub repository a project's workspace is checked out of (worktrees/paths.ts repoPath).
const repoOf = async (projectId: number): Promise<string> =>
  (await import('../modules/worktrees/paths')).repoPath(projectId);

describe('creating a project', () => {
  // High tier (data integrity). Bug caught: a project with no address whose hub repository has no
  // default branch with a commit (a worktree then has nothing to start from) or has a remote (work
  // pushed elsewhere), or whose workspace is not the hub's checkout of that branch, or a description
  // dropped on save (ignored on create, cleared by a rename that leaves it out, or not changed by an
  // update that gives it), so agents read a wrong one in list_projects.
  test('with no address makes a hub repository with a first commit on main, the workspace its checkout, and keeps its description', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const user = await h.newUser();
    const created = await createProject(user, { name: 'Scratch', description: '  Try things  ' });
    expect(created.description).toBe('Try things');

    expect(created.githubUrl).toBeNull();
    expect(dirname(created.workspacePath)).toBe(h.workspaceRoot);
    const repoDir = await repoOf(created.id);
    const main = await repoGit.tipOf(repoDir, 'refs/heads/main');
    expect(main).toMatch(/^[0-9a-f]{40}$/);
    expect(await repoGit.localDefault(repoDir)).toBe('main');
    expect(await repoGit.checkoutTip(repoDir, created.workspacePath)).toBe(main);
    expect(await readFile(join(repoDir, 'config'), 'utf8')).not.toContain('[remote');
    const read = await h.api(user, 'GET', `/api/v1/projects/${created.id}`);
    expect(read.json).toEqual(created);

    const path = `/api/v1/projects/${created.id}`;
    const renamed = await h.api(user, 'PUT', path, { name: 'Sandbox' });
    const described = await h.api(user, 'PUT', path, { name: 'Sandbox', description: 'Spikes' });
    expect([renamed.json.description, described.json.description]).toEqual([
      'Try things',
      'Spikes',
    ]);
    expect((await h.api(user, 'GET', path)).json.description).toBe('Spikes');
  });

  // High tier (secrets, data integrity). Bug caught: a clone that stores the GitHub token in
  // .git/config (the usual https://token@ address) or in the row leaves it readable by every agent
  // in that project; a POST that waits for git, or answers 'ready' before the clone is, hands the
  // client a project with no workspace; a finished clone never pushed leaves the client on
  // 'cloning' for good.
  test('with an address answers at once as cloning, then the clone finishes and is pushed as ready, with the token in neither the clone nor the row', async () => {
    await h.fixtureRepo('acme', 'widget');
    const user = await h.newUser();
    await h.newGitToken(user);
    const client = h.connect(user);
    await client.opened;
    const created = await createProject(user, {
      name: 'Widget',
      githubUrl: 'https://github.com/acme/widget.git',
    });

    expect(created.githubUrl).toBe('https://github.com/acme/widget');
    expect(created.status).toBe('cloning');
    const pushed = await client.next(
      (message) =>
        message.type === 'rowUpdated' &&
        message.kind === 'project' &&
        message.row.id === created.id,
    );
    await client.close();
    expect(pushed.row.status).toBe('ready');
    expect(pushed.row.failure).toBeNull();
    expect((await h.api(user, 'GET', `/api/v1/projects/${created.id}`)).json.status).toBe('ready');
    expect(await readFile(join(created.workspacePath, 'README.md'), 'utf8')).toContain(
      'acme/widget',
    );
    const repoDir = await repoOf(created.id);
    const stored = [
      await readFile(join(repoDir, 'config'), 'utf8'),
      await readFile(join(created.workspacePath, '.git'), 'utf8'),
    ].join('\n');
    const header = Buffer.from(`x-access-token:${TEST_GITHUB_TOKEN}`).toString('base64');
    for (const secret of [TEST_GITHUB_TOKEN, header]) {
      expect(stored).not.toContain(secret);
      expect(JSON.stringify(created)).not.toContain(secret);
      expect(JSON.stringify(pushed)).not.toContain(secret);
    }
  });

  // High tier (secrets). Bug caught: a clone started for a user with no GitHub token of their own
  // (failing later with git's text, or running on someone else's token) instead of refused at once
  // with where to add one, leaving a row behind; a clone handed another user's token, or this
  // user's with the line break it was pasted with (git's Authorization header then breaks), which
  // the fixture github.com, serving over file://, would never notice, so the token the fetch is
  // handed is checked itself; a clone on the stored token that never stamps its last use, so the
  // Secrets page shows a token in use as never used.
  test('needs the user’s own GitHub token, clones with it, and stamps its last use', async () => {
    await h.fixtureRepo('acme', 'stamped');
    const user = await h.newUser();
    await h.newGitToken(await h.newUser());
    const body = { name: 'Stamped', githubUrl: 'https://github.com/acme/stamped' };
    const refused = await h.api(user, 'POST', '/api/v1/projects', body);
    expect([refused.status, refused.json.error]).toEqual([
      409,
      'Cloning from GitHub needs your GitHub token. Add it in Settings › Secrets, then add the project again.',
    ]);
    expect((await h.api(user, 'GET', '/api/v1/projects')).json).toEqual([]);

    const own = `ghp_own_${crypto.randomUUID().replaceAll('-', '')}`;
    const saved = await h.api(user, 'POST', '/api/v1/secrets', { kind: 'git', value: `${own}\n` });
    expect(saved.status).toBe(201);
    const { repoGit } = await import('../modules/git/repoGit');
    const realFetch = repoGit.fetch;
    const handed: Array<string> = [];
    repoGit.fetch = async (repoDir, slug, token) => {
      handed.push(token);
      await realFetch(repoDir, slug, token);
    };
    const client = h.connect(user);
    await client.opened;
    try {
      const created = await createProject(user, body);
      const pushed = await client.next(
        (m) => m.type === 'rowUpdated' && m.kind === 'project' && m.row.id === created.id,
      );
      expect(pushed.row.status).toBe('ready');
    } finally {
      repoGit.fetch = realFetch;
      await client.close();
    }
    expect(handed).toEqual([own]);
    const [token] = (await h.api(user, 'GET', '/api/v1/secrets?kind=git')).json;
    expect(token.lastUsedAt).not.toBeNull();
  });

  // High tier (data integrity, secrets). Bug caught: a clone whose token is gone by the time it
  // reads it (deleted around the API, which refuses while the project exists) left 'cloning' for
  // good, failing with git's text, or run with an empty credential, instead of failed with what to
  // do and pushed.
  test('a token gone before the clone reads it fails the clone with what to do', async () => {
    await h.fixtureRepo('acme', 'orphan');
    const user = await h.newUser();
    await h.newGitToken(user);
    const { default: Project } = await import('../database/models/Project');
    const { default: Secret } = await import('../database/models/Secret');
    const { repoGit } = await import('../modules/git/repoGit');
    const realFetch = repoGit.fetch;
    const handed: Array<string> = [];
    repoGit.fetch = async (repoDir, slug, token) => {
      handed.push(token);
      await realFetch(repoDir, slug, token);
    };
    // the row is written, then the token goes before the clone, which runs after the response
    const hook = 'test-delete-git-token';
    Project.addHook('afterCreate', hook, async () => {
      await Secret.destroy({ where: { userId: user, kind: 'git' } });
    });
    const client = h.connect(user);
    await client.opened;
    try {
      const created = await createProject(user, {
        name: 'Orphan',
        githubUrl: 'https://github.com/acme/orphan',
      });
      const pushed = await client.next(
        (m) => m.type === 'rowUpdated' && m.kind === 'project' && m.row.id === created.id,
      );
      expect([pushed.row.status, pushed.row.failure]).toEqual([
        'failed',
        'Cloning from GitHub needs your GitHub token. Add it in Settings › Secrets, then add the project again.',
      ]);
      expect(await exists(created.workspacePath)).toBe(false);
    } finally {
      Project.removeHook('afterCreate', hook);
      repoGit.fetch = realFetch;
      await client.close();
    }
    expect(handed).toEqual([]);
  });

  // High tier (data integrity, secrets). Bug caught: a failed clone that leaves its directory or
  // its hub repository behind, never tells the client (a row stuck on 'cloning'), or whose message
  // carries git's output (which can echo credentials and paths).
  test('a clone that fails is pushed as failed with fixed text and leaves no directory', async () => {
    const user = await h.newUser();
    await h.newGitToken(user);
    const client = h.connect(user);
    await client.opened;
    const before = await readdir(h.workspaceRoot);

    const res = await h.api(user, 'POST', '/api/v1/projects', {
      name: 'Missing',
      githubUrl: 'https://github.com/acme/does-not-exist',
    });
    expect(res.status).toBe(201);
    expect(res.json.status).toBe('cloning');
    const pushed = await client.next(
      (message) =>
        message.type === 'rowUpdated' &&
        message.kind === 'project' &&
        message.row.id === res.json.id,
    );
    await client.close();

    expect(pushed.row.status).toBe('failed');
    expect(pushed.row.failure).toContain('Could not clone');
    const read = await h.api(user, 'GET', `/api/v1/projects/${res.json.id}`);
    expect(read.json.status).toBe('failed');
    for (const text of [JSON.stringify(pushed), read.text]) {
      expect(text).not.toContain(TEST_GITHUB_TOKEN);
      expect(text).not.toContain(h.workspaceRoot);
    }
    expect(await readdir(h.workspaceRoot)).toEqual(before);
    expect(await exists(await repoOf(res.json.id))).toBe(false);
  });
});

describe('deleting a project', () => {
  // High tier (destructive, data integrity). Bug caught: a delete that removes a path taken from
  // the row without checking it is a workspace would wipe any directory a corrupted row names; a
  // delete of a project that still has a plan answering 500 (the plan's key refuses it) or removing
  // the workspace before it is refused, instead of a 409 that says to move the plan.
  test('removes its workspace once it has no plans, and never a directory outside PROJECTS_ROOT', async () => {
    const user = await h.newUser();
    const created = await createProject(user, { name: 'Doomed' });
    const plan = await h.api(user, 'POST', '/api/v1/plans', { title: 'P', projectId: created.id });
    const held = await h.api(user, 'DELETE', `/api/v1/projects/${created.id}`);
    expect([held.status, held.json.error]).toEqual([409, expect.stringContaining('Move the plan')]);
    expect(await exists(created.workspacePath)).toBe(true);
    const moved = await h.api(user, 'PATCH', `/api/v1/plans/${plan.json.id}`, {
      version: 1,
      projectId: await h.newProject(user, 'Kept'),
    });
    expect(moved.status).toBe(200);

    const precious = join(h.outsideRoot, 'precious');
    await mkdir(precious);
    await writeFile(join(precious, 'keep.txt'), 'keep');
    const { default: Project } = await import('../database/models/Project');
    const rogue = await Project.create({ userId: user, name: 'Rogue', workspacePath: precious });

    expect((await h.api(user, 'DELETE', `/api/v1/projects/${created.id}`)).status).toBe(204);
    expect(await exists(created.workspacePath)).toBe(false);
    expect((await h.api(user, 'GET', `/api/v1/projects/${created.id}`)).status).toBe(404);

    expect((await h.api(user, 'DELETE', `/api/v1/projects/${rogue.id}`)).status).toBe(204);
    expect(await Project.findByPk(rogue.id)).toBeNull();
    expect(await exists(join(precious, 'keep.txt'))).toBe(true);
  });
});

describe('deleting a project that has plans', () => {
  // High tier (destructive, data integrity). Bug caught: a project whose plans are all cancelled
  // (archive_plan) could never be deleted, since the guard counted every plan and no route deletes a
  // plan; and the opposite slip, a delete that drops a live plan with the project instead of
  // refusing. Also the lesson link to a cancelled plan, whose key has no ON DELETE action and would
  // make the delete fail at commit, and the plan's cards, which must outlive it.
  test('deletes a project with only cancelled plans, keeping their cards and lessons, and refuses one with a live plan', async () => {
    const user = await h.newUser();
    const created = await createProject(user, { name: 'Archived plans' });
    const { default: BoardPlan } = await import('../database/models/BoardPlan');
    const { default: Task } = await import('../database/models/Task');
    const { default: Lesson } = await import('../database/models/Lesson');
    const { default: LessonPlan } = await import('../database/models/LessonPlan');
    const cancelled = await BoardPlan.create({
      userId: user,
      projectId: created.id,
      title: 'Old',
      status: 'cancelled',
    });
    const card = await Task.create({
      userId: user,
      projectId: created.id,
      planId: cancelled.id,
      title: 'Old card',
      status: 'cancelled',
    });
    const lesson = await Lesson.create({
      userId: user,
      class: 'c',
      cause: 'c',
      appliesWhen: 'c',
      changeTargetKind: 'rule',
      changeTarget: 'c',
      endState: 'c',
    });
    await LessonPlan.create({
      lessonId: lesson.id,
      planId: cancelled.id,
      userId: user,
      kind: 'from',
    });
    expect((await h.api(user, 'DELETE', `/api/v1/projects/${created.id}`)).status).toBe(204);
    expect(await BoardPlan.count({ where: { userId: user } })).toBe(0);
    expect(await LessonPlan.count({ where: { userId: user } })).toBe(0);
    expect(await Lesson.findByPk(lesson.id)).not.toBeNull();
    const keptCard = await Task.findByPk(card.id);
    expect([keptCard?.planId, keptCard?.projectId]).toEqual([null, null]);

    const held = await createProject(user, { name: 'Live plan' });
    await BoardPlan.create({ userId: user, projectId: held.id, title: 'Live' });
    await BoardPlan.create({ userId: user, projectId: held.id, title: 'Old', status: 'cancelled' });
    const refused = await h.api(user, 'DELETE', `/api/v1/projects/${held.id}`);
    expect([refused.status, refused.json.error]).toEqual([
      409,
      expect.stringContaining('Move the plan'),
    ]);
    expect(await BoardPlan.count({ where: { projectId: held.id } })).toBe(2);
  });
});

describe('clones that end without a finished row', () => {
  const FAILED_AT_START = 'The server stopped during the clone';

  // High tier (data integrity, destructive). Bug caught: a start that leaves a stuck 'cloning'
  // row for good (the client never leaves "cloning", the half-made directory stays), or one that
  // also touches a 'ready' project that has nothing to do with the interrupted clone.
  test('at start a stuck cloning row becomes failed with fixed text and its directory and hub repository are gone, and a ready row is untouched', async () => {
    const user = await h.newUser();
    const { default: Project } = await import('../database/models/Project');
    const { failInterruptedClones } = await import('../modules/projects/projects');
    const stuckPath = join(h.workspaceRoot, crypto.randomUUID());
    const readyPath = join(h.workspaceRoot, crypto.randomUUID());
    for (const path of [stuckPath, readyPath]) {
      await mkdir(path);
      await writeFile(join(path, 'half.txt'), 'x');
    }
    const stuck = await Project.create({
      userId: user,
      name: 'Stuck',
      githubUrl: 'https://github.com/acme/stuck',
      workspacePath: stuckPath,
      status: 'cloning',
    });
    const ready = await Project.create({ userId: user, name: 'Fine', workspacePath: readyPath });
    const stuckRepo = await repoOf(stuck.id);
    await mkdir(stuckRepo, { recursive: true });

    expect(await failInterruptedClones()).toBeGreaterThanOrEqual(1);
    expect(await exists(stuckRepo)).toBe(false);

    await stuck.reload();
    expect(stuck.status).toBe('failed');
    expect(stuck.failure).toBe(FAILED_AT_START);
    expect(stuck.workspacePath).toBeNull();
    expect(await exists(stuckPath)).toBe(false);
    await ready.reload();
    expect(ready.status).toBe('ready');
    expect(ready.failure).toBeNull();
    expect(ready.workspacePath).toBe(readyPath);
    expect(await exists(join(readyPath, 'half.txt'))).toBe(true);
  });

  // High tier (data integrity). Bug caught: a local create that failed and then could not delete its
  // row threw the row's error in place of the create's own, and left the hub repository and the
  // directory behind with a 'ready' row pointing at nothing.
  test('a local create that fails, with its row undeletable, removes the rest, marks the row failed and throws its own error', async () => {
    const user = await h.newUser();
    const { default: Project } = await import('../database/models/Project');
    const { repoGit } = await import('../modules/git/repoGit');
    const { saveProject } = await import('../modules/projects/projects');
    const folders = await readdir(h.workspaceRoot);
    const commit = spyOn(repoGit, 'commitFolder').mockImplementationOnce(async () => {
      throw new Error('the first commit failed');
    });
    const destroy = spyOn(Project.prototype, 'destroy').mockImplementationOnce(async () => {
      throw new Error('the row cannot be deleted');
    });
    try {
      await expect(saveProject(user, { name: 'Undeletable' })).rejects.toThrow(
        'the first commit failed',
      );
    } finally {
      commit.mockRestore();
      destroy.mockRestore();
    }
    const row = await Project.findOne({ where: { userId: user, name: 'Undeletable' } });
    expect(row?.status).toBe('failed');
    expect(await exists(await repoOf(row?.id ?? 0))).toBe(false);
    expect(await readdir(h.workspaceRoot)).toEqual(folders);
  });

  // High tier (data integrity). Bug caught: a clone that finishes after its project was deleted
  // resurrects the row (or reports it) and leaves the directory it made on disk for good.
  test('a clone that finishes after its project was deleted leaves no row and no directory', async () => {
    await h.fixtureRepo('acme', 'late');
    const { repoGit } = await import('../modules/git/repoGit');
    const { default: Project } = await import('../database/models/Project');
    const realFetch = repoGit.fetch;
    const realAdd = repoGit.addDetached;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the clone starts only once the project is deleted, which is the order a late clone ends in
    const clone: { made: boolean | null } = { made: null };
    repoGit.fetch = async (repoDir, slug, token) => {
      await held;
      await realFetch(repoDir, slug, token);
    };
    repoGit.addDetached = async (repoDir, path, sha) => {
      await realAdd(repoDir, path, sha);
      clone.made = await exists(path);
    };
    try {
      const user = await h.newUser();
      await h.newGitToken(user);
      const created = await createProject(user, {
        name: 'Late',
        githubUrl: 'https://github.com/acme/late',
      });
      expect((await h.api(user, 'DELETE', `/api/v1/projects/${created.id}`)).status).toBe(204);
      release();

      // the clone makes the directory, then finishClone finds no row and must remove it again
      const deadline = Date.now() + 500;
      while (
        Date.now() < deadline &&
        (clone.made === null || (await exists(created.workspacePath)))
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(clone.made).toBe(true);
      expect(await exists(created.workspacePath)).toBe(false);
      expect(await Project.findByPk(created.id)).toBeNull();
    } finally {
      repoGit.fetch = realFetch;
      repoGit.addDetached = realAdd;
    }
  });
});

describe('ownership', () => {
  // High tier (authorization). Bug caught: a project endpoint that forgets to scope by user lets
  // user B read, rename, delete or attach user A's project (an IDOR).
  test('user B cannot read, change, delete or attach user A’s project', async () => {
    const userA = await h.newUser();
    const userB = await h.newUser();
    const project = await createProject(userA, { name: 'Mine' });
    const path = `/api/v1/projects/${project.id}`;

    expect((await h.api(userB, 'GET', path)).status).toBe(404);
    expect((await h.api(userB, 'GET', `${path}/agents`)).status).toBe(404);
    expect((await h.api(userB, 'PUT', path, { name: 'Taken' })).status).toBe(404);
    expect((await h.api(userB, 'PUT', `${path}/git-approvals`, { merge: 'never' })).status).toBe(
      404,
    );
    expect((await h.api(userB, 'PUT', `${path}/verify-fail-limit`, { limit: 2 })).status).toBe(404);
    expect((await h.api(userB, 'DELETE', path)).status).toBe(404);
    expect((await h.api(userB, 'GET', '/api/v1/projects')).json).toEqual([]);

    // the attach path: B's own agent cannot be given A's project
    const agent = await h.api(userB, 'POST', '/api/v1/agents', agentBody('B’s agent'));
    expect(agent.status).toBe(201);
    const attach = await h.api(userB, 'PUT', `/api/v1/agents/${agent.json.id}`, {
      ...agentBody('B’s agent', [project.id]),
    });
    expect(attach.status).toBe(404);

    // and if the module check were ever skipped, the composite foreign keys still refuse it
    const { default: AgentProject } = await import('../database/models/AgentProject');
    await expect(
      AgentProject.create({ agentId: agent.json.id, projectId: project.id, userId: userB }),
    ).rejects.toThrow();

    // A's project is untouched
    const mine = await h.api(userA, 'GET', path);
    expect(mine.json.name).toBe('Mine');
    expect(mine.json.gitApprovals.merge).toBe('always');
    expect(await exists(project.workspacePath)).toBe(true);
  });
});

describe('git approvals', () => {
  // Medium tier (an endpoint). Bug caught: a new project not on the defaults; a save that does not
  // answer the full row (the client swaps the answer in), drops the switches it was not given, or
  // takes a body that names none; a rename that resets the switches.
  test('PUT /projects/:id/git-approvals sets the switches named and answers the full row', async () => {
    const user = await h.newUser();
    const project = await createProject(user, { name: 'Gate' });
    const path = `/api/v1/projects/${project.id}`;
    expect((await h.api(user, 'GET', path)).json.gitApprovals).toEqual({
      push: false,
      prCreate: false,
      issueCreate: false,
      merge: 'always',
      worktreeRemove: true,
      workflowDispatch: true,
    });
    const saved = await h.api(user, 'PUT', `${path}/git-approvals`, { push: true, merge: 'never' });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ id: project.id, name: 'Gate', status: 'ready' });
    expect(saved.json.gitApprovals).toEqual({
      push: true,
      prCreate: false,
      issueCreate: false,
      merge: 'never',
      worktreeRemove: true,
      workflowDispatch: true,
    });
    expect((await h.api(user, 'PUT', `${path}/git-approvals`, {})).status).toBe(400);
    expect((await h.api(user, 'PUT', `${path}/git-approvals`, { merge: true })).status).toBe(400);
    expect((await h.api(user, 'PUT', `${path}/git-approvals`, { merge: 'sometimes' })).status).toBe(
      400,
    );
    expect((await h.api(user, 'PUT', path, { name: 'Gate 2' })).json.gitApprovals).toEqual(
      saved.json.gitApprovals,
    );
  });
});

describe('verification round limit', () => {
  // Medium tier (an endpoint). Bug caught: a new project not on 3; a value the lead rule cannot use
  // (0, a fraction, a negative, a string) or an extra key saved; null refused, which is how a
  // project gets no limit; a save that does not answer the full row.
  test('PUT /projects/:id/verify-fail-limit takes a whole number from 1 or null, and answers the full row', async () => {
    const user = await h.newUser();
    const project = await createProject(user, { name: 'Rounds' });
    const path = `/api/v1/projects/${project.id}`;
    expect((await h.api(user, 'GET', path)).json.verifyFailLimit).toBe(3);
    const saved = await h.api(user, 'PUT', `${path}/verify-fail-limit`, { limit: 2 });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ id: project.id, name: 'Rounds', verifyFailLimit: 2 });
    for (const refused of [{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: '2' }, {}]) {
      expect((await h.api(user, 'PUT', `${path}/verify-fail-limit`, refused)).status).toBe(400);
    }
    expect(
      (await h.api(user, 'PUT', `${path}/verify-fail-limit`, { limit: 2, merge: 'never' })).status,
    ).toBe(400);
    expect((await h.api(user, 'GET', path)).json.verifyFailLimit).toBe(2);
    const none = await h.api(user, 'PUT', `${path}/verify-fail-limit`, { limit: null });
    expect(none.status).toBe(200);
    expect(none.json.verifyFailLimit).toBeNull();
  });
});

describe('pinned projects', () => {
  // High tier (data integrity, authorization). Bug caught: a save that appends instead of
  // replacing, so an unpinned project stays pinned or positions repeat or leave gaps; a request
  // naming another user's project pinning it, or half-applying before it is refused; a deleted
  // project still holding a position; a pin list of one user changing another's.
  test('PUT /projects/pins replaces the owner list, answers every row, and refuses what is not the owner or not valid', async () => {
    const user = await h.newUser();
    const stranger = await h.newUser();
    const [alpha, bravo, charlie] = [
      await createProject(user, { name: 'Alpha' }),
      await createProject(user, { name: 'Bravo' }),
      await createProject(user, { name: 'Charlie' }),
    ];
    const foreign = await createProject(stranger, { name: 'Foreign' });
    const positions = async (who: number) =>
      Object.fromEntries(
        (
          (await h.api(who, 'GET', '/api/v1/projects')).json as Array<{
            name: string;
            pinPosition: number | null;
          }>
        ).map((row) => [row.name, row.pinPosition]),
      );
    expect(await positions(user)).toEqual({ Alpha: null, Bravo: null, Charlie: null });

    const pinned = await h.api(user, 'PUT', '/api/v1/projects/pins', {
      ids: [charlie.id, alpha.id],
    });
    expect(pinned.status).toBe(200);
    expect(
      (pinned.json as Array<{ name: string; pinPosition: number | null }>).map((row) => [
        row.name,
        row.pinPosition,
      ]),
    ).toEqual([
      ['Alpha', 1],
      ['Bravo', null],
      ['Charlie', 0],
    ]);

    const reordered = await h.api(user, 'PUT', '/api/v1/projects/pins', {
      ids: [alpha.id, bravo.id, charlie.id],
    });
    expect(reordered.status).toBe(200);
    expect(await positions(user)).toEqual({ Alpha: 0, Bravo: 1, Charlie: 2 });
    expect((await h.api(user, 'PUT', '/api/v1/projects/pins', { ids: [bravo.id] })).status).toBe(
      200,
    );
    expect(await positions(user)).toEqual({ Alpha: null, Bravo: 0, Charlie: null });

    for (const refused of [{ ids: [alpha.id, foreign.id] }, { ids: [alpha.id, 999999999] }]) {
      expect((await h.api(user, 'PUT', '/api/v1/projects/pins', refused)).status).toBe(404);
    }
    for (const invalid of [
      { ids: [alpha.id, alpha.id] },
      { ids: ['1'] },
      { ids: [0] },
      { ids: [1.5] },
      {},
      { ids: [], other: 1 },
    ]) {
      expect((await h.api(user, 'PUT', '/api/v1/projects/pins', invalid)).status).toBe(400);
    }
    expect(await positions(user)).toEqual({ Alpha: null, Bravo: 0, Charlie: null });
    expect(await positions(stranger)).toEqual({ Foreign: null });

    await h.api(stranger, 'PUT', '/api/v1/projects/pins', { ids: [foreign.id] });
    expect(await positions(user)).toEqual({ Alpha: null, Bravo: 0, Charlie: null });

    expect((await h.api(user, 'DELETE', `/api/v1/projects/${bravo.id}`)).status).toBe(204);
    expect((await h.api(user, 'PUT', '/api/v1/projects/pins', { ids: [charlie.id] })).status).toBe(
      200,
    );
    expect(await positions(user)).toEqual({ Alpha: null, Charlie: 0 });
    expect((await h.api(user, 'PUT', '/api/v1/projects/pins', { ids: [] })).status).toBe(200);
    expect(await positions(user)).toEqual({ Alpha: null, Charlie: null });
    expect(await positions(stranger)).toEqual({ Foreign: 0 });
  });
});

describe('attaching projects to an agent', () => {
  // High tier (data integrity, idempotent writes). Bug caught: an update that appends instead of
  // replacing (or doubles on a retry) leaves an agent permitted in projects the user removed, and
  // one that treats a missing list as empty silently detaches everything.
  test('PUT /agents replaces the set, twice gives the same agent, and the list is required', async () => {
    const user = await h.newUser();
    const first = await createProject(user, { name: 'First' });
    const second = await createProject(user, { name: 'Second' });
    const created = await h.api(user, 'POST', '/api/v1/agents', agentBody('Worker', [first.id]));
    expect(created.status).toBe(201);
    expect(created.json.projectIds).toEqual([first.id]);
    const agentPath = `/api/v1/agents/${created.json.id}`;

    const both = agentBody('Worker', [second.id, first.id]);
    const once = await h.api(user, 'PUT', agentPath, both);
    const twice = await h.api(user, 'PUT', agentPath, both);
    // the same set both times, in one canonical order (updatedAt moves on every save, so the
    // whole row is not compared)
    expect(once.json.projectIds).toEqual([first.id, second.id]);
    expect(twice.json.projectIds).toEqual([first.id, second.id]);
    expect((await h.api(user, 'GET', agentPath)).json.projectIds).toEqual([first.id, second.id]);

    await h.api(user, 'PUT', agentPath, agentBody('Worker', [second.id]));
    expect((await h.api(user, 'GET', agentPath)).json.projectIds).toEqual([second.id]);
    expect((await h.api(user, 'GET', `/api/v1/projects/${first.id}/agents`)).json).toEqual([]);
    expect((await h.api(user, 'GET', `/api/v1/projects/${second.id}/agents`)).json).toEqual([
      { id: created.json.id, name: 'Worker' },
    ]);

    const missing = await h.api(user, 'PUT', agentPath, agentBody('Worker'));
    expect(missing.status).toBe(400);
    expect((await h.api(user, 'GET', agentPath)).json.projectIds).toEqual([second.id]);
  });
});

describe('launching in a project', () => {
  // High tier (authorization, one project per launch). Bug caught: a launch that accepts a project
  // the agent is not attached to, that differs in its refusal between "not yours" and "not
  // attached" (a probe learns which ids exist), that takes a list, or that runs in a directory
  // outside PROJECTS_ROOT (the hub's own tree) or one that is gone.
  test('resolveLaunchProject answers only for an attached, owned, existing workspace, with one refusal', async () => {
    const { resolveLaunchProject } = await import('../modules/projects/launch');
    const { LibraryError } = await import('../modules/library/errors');
    const { default: Project } = await import('../database/models/Project');
    const { default: AgentProject } = await import('../database/models/AgentProject');

    const userA = await h.newUser();
    const userB = await h.newUser();
    const attached = await createProject(userA, { name: 'Attached' });
    const loose = await createProject(userA, { name: 'Loose' });
    const agentA = (await h.api(userA, 'POST', '/api/v1/agents', agentBody('A', [attached.id])))
      .json.id as number;
    const agentB = (await h.api(userB, 'POST', '/api/v1/agents', agentBody('B'))).json.id as number;

    // the hub's checkout of the project's repository, the repository mounted beside it
    expect(await resolveLaunchProject(userA, agentA, attached.id)).toEqual({
      cwd: attached.workspacePath,
      gitDir: await repoOf(attached.id),
    });

    const refusal = async (attempt: Promise<unknown>): Promise<string> => {
      const error = await attempt.then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(LibraryError);
      expect((error as InstanceType<typeof LibraryError>).kind).toBe('notFound');
      return (error as Error).message;
    };

    // a rogue row whose workspace is outside PROJECTS_ROOT, attached the legitimate way
    const rogue = await Project.create({
      userId: userA,
      name: 'Rogue',
      workspacePath: h.outsideRoot,
    });
    await AgentProject.create({ agentId: agentA, projectId: rogue.id, userId: userA });

    const messages = await Promise.all([
      refusal(resolveLaunchProject(userA, agentA, loose.id)), // owned, not attached
      refusal(resolveLaunchProject(userB, agentB, attached.id)), // someone else's
      refusal(resolveLaunchProject(userA, agentB, attached.id)), // someone else's agent
      refusal(resolveLaunchProject(userA, agentA, 999_999_999)), // does not exist
      refusal(resolveLaunchProject(userA, agentA, [attached.id, loose.id] as unknown as number)),
      refusal(resolveLaunchProject(userA, agentA, rogue.id)), // attached, but outside the root
    ]);
    expect(new Set(messages).size).toBe(1);

    await rm(attached.workspacePath, { recursive: true });
    await refusal(resolveLaunchProject(userA, agentA, attached.id)); // attached, directory gone
  });
});

describe('the scratch folders of sessions with no project', () => {
  // High tier (destructive, and the sandbox's boundary). Bug caught: a start-up sweep that leaves
  // a folder a killed hub left behind, deletes a folder the conversion moved aside (the only copy of
  // what it holds until its rerun), or touches a project workspace beside the scratch root; the
  // scratch root taken for a workspace, so a project row naming it launches in every session's
  // folder at once or deletes them all; the sandbox started in a path under the scratch root that is
  // not one session's own folder (the root itself, a name that is no session id, a folder inside
  // one). Each refusal throws before anything is spawned.
  test('the sweep removes only scratch folders, and only a session’s own folder is a place to run', async () => {
    const { isWorkspacePath, scratchPath, sweepScratch } =
      await import('../modules/projects/workspace');
    const { confinedSpawn } = await import('../modules/claude/confine');
    const project = await createProject(await h.newUser(), { name: 'Beside' });
    const left = scratchPath(crypto.randomUUID());
    await mkdir(left, { recursive: true });
    await writeFile(join(left, 'half-done.txt'), 'a run the restart cut off');
    // a workspace a conversion moved aside, which its rerun or the owner removes
    const aside = join(dirname(left), `.converted-1-${crypto.randomUUID()}`);
    await mkdir(aside);

    await sweepScratch();
    const root = dirname(left);
    expect([await exists(left), await exists(aside), await exists(project.workspacePath)]).toEqual([
      false,
      true,
      true,
    ]);

    expect(isWorkspacePath(root)).toBe(false);
    const spawnIn = (cwd: string) => () =>
      confinedSpawn(cwd, { readOnly: false, token: '' })({
        command: '/usr/bin/true',
        args: [],
        env: { HOME: '/home/agent' },
        signal: new AbortController().signal,
      });
    for (const cwd of [root, join(root, 'not-a-session'), join(left, 'inside')]) {
      expect(spawnIn(cwd)).toThrow(
        'An agent can only run in a project workspace, its scratch folder or its worktree',
      );
    }
  });
});
