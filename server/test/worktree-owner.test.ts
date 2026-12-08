import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeStandInRoot } from './editorStandIn';
import { git } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { ApiResponse, Harness } from './harness';
import type { GitChangeFields } from '../../shared/validation/LibraryChange';

/*
 * Worktrees of the owner's own (kind owner, migration 86; worktrees/lifecycle.ts
 * createOwnerWorktree): made through the real HTTP layer on a real hub repository of a real project
 * (projects.ts saveProject), judged by the real reconcile pass, removed by the owner's removal with
 * a real editor running on them (the editor's launch in the real sandbox, with the stand-in for
 * openvscode-server, editorStandIn.ts), and kept out of the agents' git paths.
 */

let h: Harness;
let userId = 0;
let projectId = 0;
let repoDir = '';

beforeAll(async () => {
  h = await startHarness();
  // read on every call (modules/editor/paths.ts, editors.ts)
  Bun.env['OPENVSCODE_ROOT'] = join(h.outsideRoot, 'openvscode');
  Bun.env['EDITOR_SCRATCH_ROOT'] = join(h.outsideRoot, 'editors');
  Bun.env['EDITOR_DATA_ROOT'] = join(h.outsideRoot, 'editor-data');
  Bun.env['EDITOR_PUBLIC_ORIGIN'] = 'http://editor.test';
  await makeStandInRoot(join(h.outsideRoot, 'openvscode'));
  userId = await h.newUser();
  const { default: User } = await import('../database/models/User');
  await User.update({ name: 'Patrick Rizzardi' }, { where: { id: userId } });
  projectId = (await h.newHubProject(userId, 'Shop Front')).id;
  const { repoPath } = await import('../modules/worktrees/paths');
  repoDir = repoPath(projectId);
  await commitToBranch(repoDir, 'main', { 'src/app.ts': 'one\n' });
});

afterAll(async () => {
  const { editors } = await import('../modules/editor/editors');
  await editors().stopAll('The test is over');
  await h.stop();
});

const create = async (body: unknown = {}, as = userId): Promise<ApiResponse> =>
  h.api(as, 'POST', `/api/v1/projects/${projectId}/worktrees`, body);

// Medium tier (the create route, the Editor's "New worktree from <base>"). Catches: a create that
// writes no real checkout, starts anywhere but the base's tip, names its branch after anything but
// the owner and the project, takes a name already in use instead of counting up, gives the row a
// session or the agent kind, leaves a row or a folder behind for a base that is not there, or makes
// one in another user's project (which answers as one that does not exist); a typed base that is
// missing or malformed refused without an error that names it (or the rule), or quietly taken for
// the default branch (a worktree of another base than the one typed), or leaving a row, a folder or
// a branch behind.
test('the owner makes worktrees of their own from the default branch, and a base that is not there is refused', async () => {
  const mainTip = await git(repoDir, ['rev-parse', 'refs/heads/main']);

  const first = await create();
  const second = await create({ base: 'main' });
  const refused = await create({ base: 'no-such-branch' });
  // refused at the edge, by the schema
  const malformedBases = ['bad..name', '-x', ''];
  const malformed = await Promise.all(malformedBases.map((base) => create({ base })));
  const stranger = await create({}, await h.newUser());

  expect([first.status, second.status, refused.status, stranger.status]).toEqual([
    201, 201, 409, 404,
  ]);
  expect(refused.json.error).toContain('no-such-branch');
  expect(malformed.map((answer) => answer.status)).toEqual([400, 400, 400]);
  expect(malformed.map((answer) => answer.json.issues[0].path)).toEqual(['base', 'base', 'base']);
  // each refusal names the base typed (the Editor shows this message and nothing else about it)
  malformed.forEach((answer, index) =>
    expect(answer.json.issues[0].message).toContain(`"${malformedBases[index]}" is not one`),
  );
  expect(first.json).toMatchObject({
    kind: 'owner',
    sessionId: null,
    projectId,
    branch: 'patrick-shop-front',
    baseBranch: 'main',
    defaultBranch: 'main',
    status: 'active',
  });
  expect(second.json.branch).toBe('patrick-shop-front-2');
  expect(await git(first.json.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(
    'patrick-shop-front',
  );
  expect(await git(first.json.path, ['rev-parse', 'HEAD'])).toBe(mainTip);
  const live = await h.api(userId, 'GET', '/api/v1/worktrees');
  expect(live.json.map((row: { branch: string }) => row.branch).sort()).toEqual([
    'patrick-shop-front',
    'patrick-shop-front-2',
  ]);
  // the refusals left nothing: no row of any status, no folder, no branch beyond the two made
  const everyRow = (await h.api(userId, 'GET', '/api/v1/worktrees?status=all')).json;
  expect(everyRow).toHaveLength(2);
  expect(everyRow.map((row: { baseBranch: string }) => row.baseBranch)).toEqual(['main', 'main']);
  // the list carries the project's default branch, which the Editor compares each base with
  expect(everyRow.map((row: { defaultBranch: string }) => row.defaultBranch)).toEqual([
    'main',
    'main',
  ]);
  expect((await readdir(h.worktreeRoot)).filter((name) => name !== '.repos').sort()).toEqual(
    everyRow.map((row: { path: string }) => row.path.split('/').pop()).sort(),
  );
  expect((await git(repoDir, ['branch', '--format=%(refname:short)'])).split('\n').sort()).toEqual([
    'main',
    'patrick-shop-front',
    'patrick-shop-front-2',
  ]);
});

// High tier (the reconcile pass deletes folders). Catches: an owner worktree judged as an agent's
// whose session is gone, so the idle rule removes the owner's worktree, folder and branch, at the
// hub's start or any pass after. The agent row beside it, idle the same way, shows the rule fires.
test.each([
  ['agent', 'abandoned'],
  ['owner', 'active'],
] as const)(
  'a pass at the start judges an idle %s worktree with no session as %s',
  async (kind, status) => {
    const { default: Worktree } = await import('../database/models/Worktree');
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const { sequelize } = await import('../database/models');
    const { repoGit } = await import('../modules/git/repoGit');
    const { newWorktreePath } = await import('../modules/worktrees/paths');
    const branch = `${kind}-idle-${crypto.randomUUID().slice(0, 8)}`;
    const path = newWorktreePath();
    await repoGit.addWorktree(repoDir, path, branch, 'refs/heads/main');
    const row = await Worktree.create({
      userId,
      projectId,
      sessionId: null,
      kind,
      branch,
      baseBranch: 'main',
      path,
      startSha: null,
    });
    // idle for 30 days, past the default 7
    await sequelize.query(`UPDATE "worktrees" SET "updatedAt" = $1 WHERE "id" = $2`, {
      bind: [new Date(Date.now() - 30 * 86_400_000), row.id],
    });

    await reconcileAll();

    await row.reload();
    expect([row.status, existsSync(path)]).toEqual([status, status === 'active']);
  },
);

// High tier (a removal throws work away for good). Catches: the owner's removal of a worktree with
// no session refusing it outright or removing it with its uncommitted work unasked, a refusal that
// does not say what would be lost, or a removal that leaves the folder or the local branch behind.
test('removing a worktree of the owner’s asks before losing its work', async () => {
  const made = (await create()).json;
  const route = `/api/v1/projects/${projectId}/editor`;
  expect((await h.api(userId, 'POST', route)).status).toBe(202);
  let editor = await h.api(userId, 'GET', route);
  while (editor.json.state === 'starting') {
    await Bun.sleep(10);
    editor = await h.api(userId, 'GET', route);
  }
  expect(editor.json.state).toBe('ready');
  await writeFile(join(made.path, 'draft.md'), 'not committed\n');

  const asked = await h.api(userId, 'DELETE', `/api/v1/worktrees/${made.id}`);
  const stillRunning = (await h.api(userId, 'GET', route)).json.state;
  const removed = await h.api(userId, 'DELETE', `/api/v1/worktrees/${made.id}`, {
    acknowledgeLostWork: true,
    lossToken: asked.json.lossToken,
  });

  expect([asked.status, asked.json.lost, stillRunning]).toEqual([
    409,
    '1 uncommitted change',
    'ready',
  ]);
  expect([removed.status, removed.json.status]).toEqual([200, 'removed']);
  // the owner's worktree was a read-write root: the editor restarted without it, and runs on
  const after = (await h.api(userId, 'GET', route)).json;
  expect(['starting', 'ready']).toContain(after.state);
  expect(after.roots.map((root: { worktreeId: number }) => root.worktreeId)).not.toContain(made.id);
  expect(existsSync(made.path)).toBe(false);
  expect(await git(repoDir, ['branch', '--list', made.branch])).toBe('');
  await h.api(userId, 'DELETE', route);
});

// High tier (a removal throws work away for good). Catches: a removal that judges what it would
// lose only before the read-write root is taken out of the editor, so a file the editor saves while
// it restarts without the root is deleted unseen; the owner must be asked again about the work as
// it is once the editor no longer holds the folder.
test('a file the editor saves while it lets go of the root makes the removal ask again, and survives', async () => {
  const made = (await create()).json;
  const { editors } = await import('../modules/editor/editors');
  const registry = editors();
  const late = join(made.path, 'saved-on-the-way-out.md');
  // the editor's restart without the root (answering true: the root was read-write) and its last save
  const lastSave = spyOn(registry, 'detachRoot').mockImplementation(async () => {
    await writeFile(late, 'the last save\n');
    return true;
  });
  let removal: ApiResponse;
  try {
    removal = await h.api(userId, 'DELETE', `/api/v1/worktrees/${made.id}`);
  } finally {
    lastSave.mockRestore();
  }

  expect([removal.status, removal.json.lost, typeof removal.json.lossToken]).toEqual([
    409,
    '1 uncommitted change',
    'string',
  ]);
  expect(existsSync(late)).toBe(true);
  expect((await h.api(userId, 'GET', '/api/v1/worktrees')).json).toContainEqual(
    expect.objectContaining({ id: made.id, status: 'active' }),
  );
});

// High tier (an agent in the owner's checkout). Catches: an agent's worktree_create or dispatch
// taking the branch the owner's worktree has checked out, an agent's git request (push, merge,
// removal) naming the owner's worktree and being accepted for the owner's approval, or an approved
// one with no asking session (which skips the session check) running on it: here a removal that
// would delete the owner's worktree.
test('no agent path reaches a worktree of the owner’s', async () => {
  const made = (await create()).json;
  const { default: Session } = await import('../database/models/Session');
  const { createWorktree } = await import('../modules/worktrees/lifecycle');
  const { repoProjectOf } = await import('../modules/worktrees/project');
  const { gitChangeSpec } = await import('../modules/worktrees/gated');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: await h.newAccount(userId),
    userId,
    agentId: await h.newAgent(userId, { name: 'Coder', projectIds: [projectId] }),
    projectId,
  });
  const fields: GitChangeFields = {
    name: 'Push',
    action: 'push',
    project: 'Shop Front',
    projectId,
    worktreeId: made.id,
    branch: made.branch,
    commit: null,
    base: null,
    title: null,
    content: null,
    method: null,
    deleteBranch: null,
    prNumber: null,
    draft: null,
    labels: [],
    detail: '',
    sessionId,
  };

  const project = await repoProjectOf(userId, projectId);

  await expect(
    createWorktree({ userId, sessionId, project, branch: made.branch, base: undefined }),
  ).rejects.toThrow(`The branch ${made.branch} is already checked out`);
  await expect(gitChangeSpec.owned(userId, fields)).rejects.toThrow('No such worktree');
  await expect(
    gitChangeSpec.apply(userId, { ...fields, action: 'worktreeRemove', sessionId: null }),
  ).rejects.toThrow('The worktree this was asked for has been removed since.');
  expect(existsSync(made.path)).toBe(true);
});

// Medium tier (the project's one editor outlives a worktree's removal). Catches: a removal that
// stops the whole project's editor (lifecycle.ts used to stop the removed worktree's own), or one
// that leaves the removed worktree listed as a root.
test("a worktree's removal leaves the project's editor running and drops the root", async () => {
  const kept = (await create()).json;
  const removed = (await create()).json;
  const route = `/api/v1/projects/${projectId}/editor`;
  const opened = await h.api(userId, 'POST', route);
  expect(opened.json.roots.map((root: { worktreeId: number }) => root.worktreeId)).toContain(
    removed.id,
  );

  expect((await h.api(userId, 'DELETE', `/api/v1/worktrees/${removed.id}`)).status).toBe(200);

  const after = await h.api(userId, 'GET', route);
  expect(after.status).toBe(200);
  expect(after.json.state).not.toBe('stopped');
  const ids = after.json.roots.map((root: { worktreeId: number }) => root.worktreeId);
  expect(ids).toContain(kept.id);
  expect(ids).not.toContain(removed.id);
  await h.api(userId, 'DELETE', route);
});

// High tier (the reconcile pass closes a row and deletes its branch when the folder reads as gone).
// Catches: a folder that could not be read (a mount gone bad, a permission) taken for one that is
// not there; only ENOENT means gone, and anything else is thrown so nothing acts on it.
test.each([
  ['ENOENT', 'gone'],
  ['EACCES', 'thrown'],
  ['EIO', 'thrown'],
] as const)('a folder whose stat fails with %s reads as %s', async (code, expected) => {
  const fs = await import('node:fs/promises');
  const { exists } = await import('../modules/worktrees/lifecycle');
  const failing = spyOn(fs, 'stat').mockImplementation(async () => {
    throw Object.assign(new Error(code), { code });
  });
  try {
    const read = await exists(h.worktreeRoot).then(
      (there) => (there ? 'there' : 'gone'),
      () => 'thrown',
    );
    expect(read).toBe(expected);
  } finally {
    failing.mockRestore();
  }
});
