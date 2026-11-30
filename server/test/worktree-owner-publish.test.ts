import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { ApiResponse, Harness } from './harness';

/*
 * The owner's push and pull request from their own worktree (worktrees/ownerPublish.ts), through
 * the real HTTP layer, on a real hub repository fetched from a real git smart HTTP server, GitHub's
 * REST API a fake on a local port (fakeGithub.ts). High tier: it writes to GitHub with the owner's
 * token and must never push another user's work, an agent's worktree, the default branch, a
 * protected one, or force anything.
 */

const OWNER = 'octo';

let h: Harness;
let host: GitHost;
let api: FakeGithub;
let userId = 0;
let strangerId = 0;
let projectId = 0;
let slug = '';
let bare = '';

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, gitRemote: host.url });
  userId = await h.newUser();
  strangerId = await h.newUser();
  await h.newGitToken(userId);
  slug = `${OWNER}/shop`;
  bare = await host.repo(OWNER, 'shop');
  api.route('GET', `/repos/${slug}`, { body: { default_branch: 'main' } });
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  projectId = (
    await Project.create({
      userId,
      name: 'shop',
      githubUrl: `https://github.com/${slug}`,
      workspacePath,
    })
  ).id;
});

afterAll(async () => {
  await Bun.sleep(50);
  await h.stop();
  await host.stop();
  await api.stop();
});

interface Made {
  id: number;
  path: string;
  branch: string;
}

// A worktree of the owner's own, made through the route, with one new commit in it.
const ownerWorktreeWithCommit = async (file: string): Promise<Made> => {
  const made = await h.api(userId, 'POST', `/api/v1/projects/${projectId}/worktrees`, {});
  expect(made.status).toBe(201);
  const { id, path, branch } = made.json;
  await commit(path, file);
  return { id, path, branch };
};

const commit = async (path: string, file: string): Promise<void> => {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, file), `${file}\n${Date.now()}\n`);
  await git(path, ['add', file]);
  await git(path, ['commit', '--quiet', '-m', `Add ${file}`]);
};

const publish = (id: number, as = userId): Promise<ApiResponse> =>
  h.api(as, 'GET', `/api/v1/worktrees/${id}/publish`);
const push = (id: number, as = userId): Promise<ApiResponse> =>
  h.api(as, 'POST', `/api/v1/worktrees/${id}/push`);
const openPull = (id: number, body: unknown, as = userId): Promise<ApiResponse> =>
  h.api(as, 'POST', `/api/v1/worktrees/${id}/pull-request`, body);

const gitHubTip = (branch: string): Promise<string | null> => host.tip(OWNER, 'shop', branch);

// Catches: a status that counts GitHub's copy wrong (a pushed branch still "ahead", or an unpushed
// one "on GitHub"), a push that is not what the hub's push does (wrong commit or branch on GitHub),
// or one that reports success while GitHub has nothing.
test('the status counts commits not on GitHub, and a push puts the branch there, never forced', async () => {
  const { id, path, branch } = await ownerWorktreeWithCommit('a.ts');
  await commit(path, 'b.ts');
  const head = await git(path, ['rev-parse', 'HEAD']);

  const before = await publish(id);
  const pushed = await push(id);
  const again = await push(id);
  const after = await publish(id);

  expect(before.status).toBe(200);
  expect(before.json).toMatchObject({
    worktreeId: id,
    branch,
    baseBranch: 'main',
    github: true,
    head,
    unpushed: 2,
    onGithub: false,
    latestSubject: 'Add b.ts',
    pullRequest: null,
  });
  expect(pushed.status).toBe(200);
  expect(pushed.json).toMatchObject({ outcome: 'pushed', sha: head });
  expect(pushed.json.publish).toMatchObject({ unpushed: 0, onGithub: true });
  expect(await gitHubTip(branch)).toBe(head);
  expect(again.json.outcome).toBe('upToDate');
  expect(after.json).toMatchObject({ unpushed: 0, onGithub: true });
  // a commit after the push is counted alone
  await commit(path, 'c.ts');
  expect((await publish(id)).json).toMatchObject({ unpushed: 1, onGithub: false });
});

// Catches: a non-owner, or an agent's worktree, reaching the owner's push or pull request, each
// answered as a worktree that does not exist (another user's) or refused (the user's own agent's),
// with nothing sent to GitHub.
test('another user, a missing worktree and an agent worktree are refused, and nothing reaches GitHub', async () => {
  const { id, branch } = await ownerWorktreeWithCommit('own.ts');
  const { default: Worktree } = await import('../database/models/Worktree');
  const { newWorktreePath } = await import('../modules/worktrees/paths');
  const { repoGit } = await import('../modules/git/repoGit');
  const { repoPath } = await import('../modules/worktrees/paths');
  const agentPath = newWorktreePath();
  await repoGit.addWorktree(
    repoPath(projectId),
    agentPath,
    'agent-branch',
    'refs/remotes/origin/main',
  );
  const agent = await Worktree.create({
    userId,
    projectId,
    sessionId: null,
    kind: 'agent',
    branch: 'agent-branch',
    baseBranch: 'main',
    path: agentPath,
    startSha: null,
  });
  await commit(agentPath, 'agent.ts');

  const stranger = [
    await publish(id, strangerId),
    await push(id, strangerId),
    await openPull(id, { title: 'x' }, strangerId),
  ];
  const missing = [
    await publish(999_999),
    await push(999_999),
    await openPull(999_999, { title: 'x' }),
  ];
  const agents = [
    await publish(agent.id),
    await push(agent.id),
    await openPull(agent.id, { title: 'x' }),
  ];

  expect(stranger.map((answer) => answer.status)).toEqual([404, 404, 404]);
  expect(missing.map((answer) => answer.status)).toEqual([404, 404, 404]);
  expect(agents.map((answer) => answer.status)).toEqual([409, 409, 409]);
  expect(agents[1]?.json.error).toContain("agent's worktree");
  expect(await gitHubTip(branch)).toBeNull();
  expect(await gitHubTip('agent-branch')).toBeNull();
  const created = api.requests.filter((request) => request.method === 'POST');
  expect(created).toEqual([]);
});

// Catches: a push to a branch GitHub holds the default or protected (the simplest push would go
// through), or one that is forced over commits GitHub has and the owner lacks.
test('the default branch and a protected branch are never pushed, and a diverged branch is refused as non-fast-forward', async () => {
  const defaulted = await ownerWorktreeWithCommit('d.ts');
  await git(defaulted.path, ['checkout', '--quiet', '-B', 'main']);
  const { default: Worktree } = await import('../database/models/Worktree');
  await Worktree.update({ branch: 'main' }, { where: { id: defaulted.id } });
  const protectedOne = await ownerWorktreeWithCommit('p.ts');
  api.route('GET', `/repos/${slug}/branches/${protectedOne.branch}`, {
    body: { protected: true },
  });
  const diverged = await ownerWorktreeWithCommit('v.ts');
  // someone else's commit on GitHub's copy of the branch
  const other = await ownerWorktreeWithCommit('other.ts');
  await git(other.path, ['push', '--quiet', bare, `HEAD:refs/heads/${diverged.branch}`]);
  const theirs = await gitHubTip(diverged.branch);

  const toMain = await push(defaulted.id);
  const toProtected = await push(protectedOne.id);
  const toDiverged = await push(diverged.id);

  expect(toMain.status).toBe(409);
  expect(toMain.json.error).toContain('default branch');
  expect(await gitHubTip('main')).not.toBe(await git(defaulted.path, ['rev-parse', 'HEAD']));
  expect(toProtected.status).toBe(409);
  expect(toProtected.json.error).toContain('protected');
  expect(await gitHubTip(protectedOne.branch)).toBeNull();
  expect(toDiverged.status).toBe(409);
  expect(toDiverged.json.error).toContain('commits yours lacks');
  expect(toDiverged.json.error).toContain('Nothing was pushed');
  expect(await gitHubTip(diverged.branch)).toBe(theirs);
});

// Catches: a pull request opened for a branch GitHub does not have at the latest commit, one made
// twice for a branch that has one open, the title, base and description not sent as given, or the
// pull request not recorded on the worktree for the status.
test('a pull request opens from the pushed branch, and the open one is answered the second time', async () => {
  const { id, path, branch } = await ownerWorktreeWithCommit('pr.ts');
  let made = 0;
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  api.route('POST', `/repos/${slug}/pulls`, () => {
    made += 1;
    return {
      status: 201,
      body: { number: 40 + made, html_url: `https://github.com/${slug}/pull/${40 + made}` },
    };
  });

  const unpushed = await openPull(id, { title: 'Add pr' });
  await push(id);
  const opened = await openPull(id, {
    title: '  Add pr  ',
    base: 'dev',
    body: 'Why',
    draft: true,
  });
  api.route('GET', `/repos/${slug}/pulls`, {
    body: [
      {
        number: 41,
        state: 'open',
        html_url: `https://github.com/${slug}/pull/41`,
        head: { ref: branch },
        base: { ref: 'dev' },
        created_at: new Date().toISOString(),
      },
    ],
  });
  const second = await openPull(id, { title: 'Again' });
  await commit(path, 'more.ts');
  const status = await publish(id);

  expect(unpushed.status).toBe(409);
  expect(unpushed.json.error).toContain('push it first');
  expect(opened.status).toBe(201);
  expect(opened.json).toMatchObject({
    number: 41,
    url: `https://github.com/${slug}/pull/41`,
    alreadyOpen: false,
  });
  const sent = api.requests.filter((request) => request.method === 'POST').at(-1);
  expect(sent?.body).toEqual({
    title: 'Add pr',
    head: branch,
    base: 'dev',
    body: 'Why',
    draft: true,
  });
  expect(second.status).toBe(200);
  expect(second.json).toMatchObject({ number: 41, alreadyOpen: true });
  expect(made).toBe(1);
  expect(status.json.pullRequest).toEqual({
    number: 41,
    url: `https://github.com/${slug}/pull/41`,
  });
  expect(status.json.unpushed).toBe(1);
});

// High tier (untrusted input that is written to GitHub). Catches: input the schema should stop
// reaching GitHub (an empty title, a malformed base, a title or description one past its cap, a NUL
// in the description), or the cap itself refusing a value exactly at it.
test.each<[string, Record<string, unknown>, string | null]>([
  ['an empty title', { title: '   ' }, 'title'],
  ['a title of 257 characters', { title: 'x'.repeat(257) }, 'title'],
  ['a malformed base', { title: 'x', base: 'bad..name' }, 'base'],
  ['a description of 60,001 characters', { title: 'x', body: 'y'.repeat(60_001) }, 'body'],
  ['a NUL in the description', { title: 'x', body: 'a\0b' }, 'body'],
  ['a title of exactly 256 characters', { title: 'x'.repeat(256) }, null],
  ['a description of exactly 60,000 characters', { title: 'x', body: 'y'.repeat(60_000) }, null],
])('a pull request with %s', async (_name, body, refusedField) => {
  const { id } = await ownerWorktreeWithCommit('bad.ts');

  const answer = await openPull(id, body);

  if (refusedField === null) {
    // past the schema: refused later only because this branch is not pushed, with nothing named
    expect(answer.status).toBe(409);
    expect(answer.json.issues).toBeUndefined();
  } else {
    expect(answer.status).toBe(400);
    expect(answer.json.issues[0].path).toBe(refusedField);
  }
});

// Catches: a pull request opened for a branch GitHub has made protected after it was pushed (the
// simplest open only checks that the tip matches), which would be a pull request into protected
// work from the owner's token.
test('a pushed branch that GitHub protects gets no pull request', async () => {
  const { id, branch } = await ownerWorktreeWithCommit('prot.ts');
  expect((await push(id)).status).toBe(200);
  api.route('GET', `/repos/${slug}/branches/${branch}`, { body: { protected: true } });
  const postsBefore = api.requests.filter((request) => request.method === 'POST').length;

  const answer = await openPull(id, { title: 'x' });

  expect(answer.status).toBe(409);
  expect(answer.json.error).toContain('protected');
  expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(postsBefore);
});

// Catches: an owner with no GitHub token pushing or opening a pull request with some other
// credential, or the refusal not saying the token is what is missing.
test('an owner with no GitHub token is refused a push and a pull request', async () => {
  const lonely = await h.newUser();
  await h.newGitToken(lonely);
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const workspacePath = newWorkspacePath();
  await mkdir(workspacePath, { recursive: true });
  const lonelyProject = await Project.create({
    userId: lonely,
    name: 'shop-lonely',
    githubUrl: `https://github.com/${slug}`,
    workspacePath,
  });
  const made = await h.api(lonely, 'POST', `/api/v1/projects/${lonelyProject.id}/worktrees`, {});
  expect(made.status).toBe(201);
  await commit(made.json.path, 'lonely.ts');
  const { default: Secret } = await import('../database/models/Secret');
  await Secret.destroy({ where: { userId: lonely, kind: 'git' } });

  const pushed = await push(made.json.id, lonely);
  const pull = await openPull(made.json.id, { title: 'x' }, lonely);

  expect(pushed.status).toBe(409);
  expect(pushed.json.error).toContain('no GitHub token');
  expect(pull.status).toBe(409);
  expect(pull.json.error).toContain('no GitHub token');
  expect(await gitHubTip(made.json.branch)).toBeNull();
});

// Catches: a project with no GitHub repository answering a push as if it could (its branches live
// in the hub only), or the status failing instead of telling the client to hide the group.
test('a project with no GitHub repository reports github false and refuses push and pull request', async () => {
  const hubOnly = (await h.newHubProject(userId, 'hub-only')).id;
  const { commitToBranch } = await import('./harness');
  const { repoPath } = await import('../modules/worktrees/paths');
  await commitToBranch(repoPath(hubOnly), 'main', { 'a.txt': 'a\n' });
  const made = await h.api(userId, 'POST', `/api/v1/projects/${hubOnly}/worktrees`, {});
  expect(made.status).toBe(201);
  await commit(made.json.path, 'x.ts');

  const status = await publish(made.json.id);
  const pushed = await push(made.json.id);
  const pull = await openPull(made.json.id, { title: 'x' });

  expect(status.status).toBe(200);
  expect(status.json).toMatchObject({
    github: false,
    onGithub: false,
    unpushed: 1,
    pullRequest: null,
  });
  expect(pushed.status).toBe(409);
  expect(pushed.json.error).toContain('no GitHub repository');
  expect(pull.status).toBe(409);
});
