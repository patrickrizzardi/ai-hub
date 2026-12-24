import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, startFakeGithub, startGitHost } from './fakeGithub';
import type { FakeGithub, GitHost } from './fakeGithub';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * The owner's worktree standing pushed to their connections (worktrees/publishFeed.ts), through the
 * real HTTP and websocket layers, on a real hub repository fetched from a real git smart HTTP
 * server, GitHub's REST API a fake on a local port (fakeGithub.ts). Medium tier: the Editor's hub
 * bar builds on it instead of polling. Each step makes the change a producer makes and waits for the
 * message it must cause, so nothing here waits on a timer of the hub's.
 */

const OWNER = 'octo';

let h: Harness;
let host: GitHost;
let api: FakeGithub;
let stopFeed: () => void;
let userId = 0;
let strangerId = 0;
let projectId = 0;
let slug = '';

beforeAll(async () => {
  host = await startGitHost(TEST_GITHUB_TOKEN);
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, gitRemote: host.url });
  userId = await h.newUser();
  strangerId = await h.newUser();
  await h.newGitToken(userId);
  slug = `${OWNER}/shop`;
  await host.repo(OWNER, 'shop');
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
  const { startPublishFeed } = await import('../modules/worktrees/publishFeed');
  stopFeed = startPublishFeed();
});

afterAll(async () => {
  stopFeed();
  await Bun.sleep(50);
  await h.stop();
  await host.stop();
  await api.stop();
});

const commit = async (path: string, file: string): Promise<string> => {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, file), `${file}\n${Date.now()}\n`);
  await git(path, ['add', file]);
  await git(path, ['commit', '--quiet', '-m', `Add ${file}`]);
  return git(path, ['rev-parse', 'HEAD']);
};

interface PublishRow {
  worktreeId: number;
  head: string | null;
  unpushed: number;
  onGithub: boolean;
  github: boolean;
  pullRequest: { number: number } | null;
}

// The first worktreePublish for the worktree that arrives after `since` messages and matches.
const publishAfter = async (
  socket: SocketClient,
  worktreeId: number,
  since: number,
  matches: (row: PublishRow) => boolean,
): Promise<PublishRow> => {
  const found = await socket.next(
    (message) =>
      message.kind === 'worktreePublish' &&
      socket.received.indexOf(message) >= since &&
      message.row.worktreeId === worktreeId &&
      matches(message.row as PublishRow),
  );
  return found.row as PublishRow;
};

const publishedFor = (socket: SocketClient, worktreeId: number): Array<PublishRow> =>
  socket.received
    .filter((message) => message.kind === 'worktreePublish')
    .map((message) => message.row as PublishRow)
    .filter((row) => row.worktreeId === worktreeId);

// Catches: a producer of the standing that sends nothing, so the Editor's bar stays stale until its
// next poll: a commit (HEAD), a push (GitHub's copy of the branch), a pull request recorded
// (prNumber), the base branch moving, and a checkout that moves HEAD with no ref written. Also: a
// repeat of an unchanged standing, one sent to another user, and one sent for an agent's worktree.
test('Medium: a commit, push, recorded PR, moved base or checkout leaves the owner’s publish standing unsent, repeated, or sent to another user or an agent worktree', async () => {
  const owner = h.connect(userId);
  const stranger = h.connect(strangerId);
  await Promise.all([owner.opened, stranger.opened]);
  const made = await h.api(userId, 'POST', `/api/v1/projects/${projectId}/worktrees`, {});
  expect(made.status).toBe(201);
  const { id, path } = made.json;
  const { repoPath } = await import('../modules/worktrees/paths');
  const repoDir = repoPath(projectId);
  const { default: Worktree } = await import('../database/models/Worktree');
  const { newWorktreePath } = await import('../modules/worktrees/paths');
  const { repoGit } = await import('../modules/git/repoGit');
  const agentPath = newWorktreePath();
  await repoGit.addWorktree(repoDir, agentPath, 'agent-branch', 'refs/remotes/origin/main');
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

  const created = await publishAfter(owner, id, 0, (row) => row.head !== null);
  expect(created).toMatchObject({ unpushed: 0, onGithub: false, pullRequest: null, github: true });

  let since = owner.received.length;
  const first = await commit(path, 'a.ts');
  expect(await publishAfter(owner, id, since, (row) => row.head === first)).toMatchObject({
    unpushed: 1,
    onGithub: false,
  });

  since = owner.received.length;
  const second = await commit(path, 'b.ts');
  expect(await publishAfter(owner, id, since, (row) => row.head === second)).toMatchObject({
    unpushed: 2,
  });

  since = owner.received.length;
  expect((await h.api(userId, 'POST', `/api/v1/worktrees/${id}/push`)).status).toBe(200);
  expect(await publishAfter(owner, id, since, (row) => row.onGithub)).toMatchObject({
    head: second,
    unpushed: 0,
  });

  since = owner.received.length;
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  api.route('POST', `/repos/${slug}/pulls`, {
    status: 201,
    body: { number: 41, html_url: `https://github.com/${slug}/pull/41` },
  });
  const opened = await h.api(userId, 'POST', `/api/v1/worktrees/${id}/pull-request`, {
    title: 'Add two',
  });
  expect(opened.status).toBe(201);
  expect(await publishAfter(owner, id, since, (row) => row.pullRequest !== null)).toMatchObject({
    pullRequest: { number: 41 },
    onGithub: true,
  });

  since = owner.received.length;
  const third = await commit(path, 'c.ts');
  await publishAfter(owner, id, since, (row) => row.head === third && row.unpushed === 1);
  since = owner.received.length;
  await git(repoDir, ['update-ref', 'refs/remotes/origin/main', third]);
  expect(
    await publishAfter(owner, id, since, (row) => row.head === third && row.unpushed === 0),
  ).toMatchObject({ onGithub: false });

  since = owner.received.length;
  await git(path, ['checkout', '--quiet', '--detach', second]);
  expect(await publishAfter(owner, id, since, (row) => row.head === second)).toMatchObject({
    head: second,
  });

  const pings = [owner, stranger];
  for (const socket of pings) {
    socket.send({ type: 'ping' });
    await socket.next((message) => message.type === 'pong');
  }
  const sent = publishedFor(owner, id);
  sent.forEach((row, index) => {
    if (index > 0) expect(JSON.stringify(row)).not.toBe(JSON.stringify(sent[index - 1]));
  });
  expect(publishedFor(owner, agent.id)).toEqual([]);
  expect(stranger.received.filter((message) => message.kind === 'worktreePublish')).toEqual([]);
  await Promise.all([owner.close(), stranger.close()]);
});

// Catches: the project's GitHub repository being attached (which flips `github` in the view, and so
// the Editor's push group) going unannounced, because no ref or worktree row changed.
test('Medium: attaching a GitHub repository to the project goes unannounced in the publish standing', async () => {
  const hubOnly = (await h.newHubProject(userId, 'hub-only')).id;
  const { commitToBranch } = await import('./harness');
  const { repoPath } = await import('../modules/worktrees/paths');
  await commitToBranch(repoPath(hubOnly), 'main', { 'a.txt': 'a\n' });
  const owner = h.connect(userId);
  await owner.opened;
  const made = await h.api(userId, 'POST', `/api/v1/projects/${hubOnly}/worktrees`, {});
  expect(made.status).toBe(201);
  await publishAfter(owner, made.json.id, 0, (row) => !row.github);

  const since = owner.received.length;
  const { default: Project } = await import('../database/models/Project');
  await Project.update(
    { githubUrl: `https://github.com/${OWNER}/hub-only` },
    { where: { id: hubOnly } },
  );

  expect(await publishAfter(owner, made.json.id, since, (row) => row.github)).toMatchObject({
    github: true,
  });
  await owner.close();
});
