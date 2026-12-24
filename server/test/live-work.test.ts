import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { git } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The live work data of a project (modules/liveWork, shared/validation/LiveWork.ts) through the real
 * HTTP and websocket layers, on a real hub repository and real worktrees checked out of it. Medium
 * tier: the snapshot and the feed an owner's Editor builds on. Each test makes its own worktrees,
 * so none leans on another's leftovers. Nothing polls: each test waits for the event it drives.
 */

let h: Harness;
let userId = 0;
let otherUserId = 0;
let accountId = 0;
let agentId = 0;

const BASE_FILES = {
  'src/a.ts': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n',
  'src/b.ts': 'line1\nline2\nline3\nline4\n',
  'keep.md': 'kept\n',
};

beforeAll(async () => {
  h = await startHarness();
  userId = await h.newUser();
  otherUserId = await h.newUser();
  accountId = await h.newAccount(userId);
  agentId = await h.newAgent(userId, { name: 'Backend Engineer' });
});

let projects = 0;

interface Project {
  projectId: number;
  repoDir: string;
}

// A project of its own for the test, with BASE_FILES on main: a test sees only its own worktrees.
const freshProject = async (): Promise<Project> => {
  projects += 1;
  const { id } = await h.newHubProject(userId, `live-work-${projects}`);
  const { repoPath } = await import('../modules/worktrees/paths');
  const repoDir = repoPath(id);
  await commitToBranch(repoDir, 'main', BASE_FILES);
  return { projectId: id, repoDir };
};

afterEach(async () => {
  const { resetLiveWork } = await import('../modules/liveWork/liveWork');
  const { clearPresence } = await import('../modules/liveWork/presenceStore');
  const { forgetSessionWorktrees } = await import('../modules/liveWork/sessionWorktree');
  resetLiveWork();
  clearPresence();
  forgetSessionWorktrees();
});

afterAll(async () => {
  await h.stop();
});

let made = 0;

interface Made {
  id: number;
  path: string;
  sessionId: string | null;
}

// A live worktree of the project on a new branch from main: an agent's (with a session of the
// Backend Engineer) or, with `agent` false, the owner's own.
const freshWorktree = async (project: Project, agent: boolean): Promise<Made> => {
  const { projectId, repoDir } = project;
  const { default: Worktree } = await import('../database/models/Worktree');
  const { default: Session } = await import('../database/models/Session');
  const { newWorktreePath } = await import('../modules/worktrees/paths');
  const { repoGit } = await import('../modules/git/repoGit');
  const path = newWorktreePath();
  made += 1;
  const branch = `live-${made}`;
  await repoGit.addWorktree(repoDir, path, branch, 'refs/heads/main');
  let sessionId: string | null = null;
  if (agent) {
    sessionId = crypto.randomUUID();
    await Session.create({ id: sessionId, accountId, userId, agentId, projectId });
  }
  const row = await Worktree.create({
    userId,
    projectId,
    sessionId,
    branch,
    baseBranch: 'main',
    path,
    startSha: null,
    kind: agent ? 'agent' : 'owner',
  });
  return { id: row.id, path, sessionId };
};

const write = async (root: string, files: Record<string, string>): Promise<void> => {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
};

const live = async ({ projectId }: Project, as = userId): Promise<{ status: number; json: any }> =>
  h.api(as, 'GET', `/api/v1/projects/${projectId}/live`);

// Polls `read` until it answers something other than undefined, for up to two seconds.
const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
  for (let tries = 0; tries < 100; tries += 1) {
    const found = await read();
    if (found !== undefined) return found;
    await Bun.sleep(20);
  }
  throw new Error('what was waited for did not happen in time');
};

// Catches: changes read against HEAD and not the merge-base (a commit would vanish from the list), a
// base that moved on showing other people's work as this worktree's, an untracked file or a
// deletion left out, counts or base ranges (hunks in base-file lines) wrong, and a rename or a
// binary file mislabelled.
test('the snapshot lists committed, uncommitted and untracked work against the merge-base', async () => {
  const project = await freshProject();
  const { projectId, repoDir } = project;
  const worktree = await freshWorktree(project, true);
  await write(worktree.path, {
    'src/a.ts': 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\n',
  });
  await git(worktree.path, ['commit', '-qam', 'committed work']);
  await write(worktree.path, { 'notes/new.md': 'first\nsecond' });
  await rm(join(worktree.path, 'keep.md'));
  await git(worktree.path, ['mv', 'src/b.ts', 'src/c.ts']);
  await write(worktree.path, { 'src/c.ts': 'line1\nline2\nline3\nline4\nline5\n' });
  // the base moves on after the branch left it: its change is not this worktree's
  await commitToBranch(repoDir, 'main', { 'unrelated.ts': 'x\n' });

  const read = await live(project);

  expect(read.status).toBe(200);
  expect(read.json.presence).toEqual([]);
  expect(read.json.collisions).toEqual([]);
  expect(read.json.worktrees).toHaveLength(1);
  const row = read.json.worktrees[0];
  expect(row).toMatchObject({
    projectId,
    worktreeId: worktree.id,
    base: 'main',
    sessionId: worktree.sessionId,
    agentName: 'Backend Engineer',
    ownerWorktree: false,
  });
  expect(row.writesPerMinute).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(row.files).toEqual([
    { path: 'keep.md', status: 'deleted', additions: 0, deletions: 1, baseRanges: [[1, 1]] },
    { path: 'notes/new.md', status: 'added', additions: 2, deletions: 0, baseRanges: [] },
    {
      path: 'src/a.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      baseRanges: [
        [2, 2],
        [8, 8],
      ],
    },
    { path: 'src/c.ts', status: 'renamed', additions: 1, deletions: 0, baseRanges: [[4, 4]] },
  ]);
});

// Catches: the owner's own worktree left out or given a session, and a worktree with no changes
// missing from the list (the strips show every worktree).
test('the owner worktree and a clean worktree are listed, with no session on the owner one', async () => {
  const project = await freshProject();
  const owner = await freshWorktree(project, false);
  const clean = await freshWorktree(project, true);

  const { json } = await live(project);

  const ids = json.worktrees.map((row: { worktreeId: number }) => row.worktreeId).sort();
  expect(ids).toEqual([owner.id, clean.id].sort());
  const ownerRow = json.worktrees.find(
    (row: { worktreeId: number }) => row.worktreeId === owner.id,
  );
  expect(ownerRow).toMatchObject({
    sessionId: null,
    agentName: null,
    ownerWorktree: true,
    files: [],
  });
});

// Catches: a collision judged by path alone, an add/add conflict read as different lines, and a path
// changed in only one worktree reported.
test('collisions name a path two worktrees changed, and say whether on the same lines', async () => {
  const project = await freshProject();
  const first = await freshWorktree(project, true);
  const second = await freshWorktree(project, true);
  await write(first.path, {
    'src/a.ts': 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n',
    'both.ts': '1\n',
    'mine.ts': 'x\n',
  });
  await write(second.path, {
    'src/a.ts': 'one\ntwo\nthree\nfour\nfive\nsix\nseven\nEIGHT\n',
    'both.ts': '2\n',
  });

  const { json } = await live(project);
  expect(json.collisions).toEqual([
    { path: 'both.ts', worktreeIds: [first.id, second.id], overlap: 'sameLines' },
    { path: 'src/a.ts', worktreeIds: [first.id, second.id], overlap: 'differentLines' },
  ]);

  await write(second.path, { 'src/a.ts': 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\n' });
  await write(first.path, { 'src/a.ts': 'ONE\nTWO\nthree\nfour\nfive\nsix\nseven\neight\n' });
  // a read within two seconds of the last is reused: start from nothing read
  (await import('../modules/liveWork/liveWork')).resetLiveWork();
  expect((await live(project)).json.collisions[1]).toEqual({
    path: 'src/a.ts',
    worktreeIds: [first.id, second.id],
    overlap: 'sameLines',
  });
});

// Catches: another user, or a missing project, reading the data (it must answer like a project that
// does not exist), and an id that is not a number reaching the module.
test("another user's project, a missing one and a bad id are refused", async () => {
  const project = await freshProject();
  expect((await live(project, otherUserId)).status).toBe(404);
  expect((await h.api(userId, 'GET', '/api/v1/projects/999999/live')).status).toBe(404);
  expect((await h.api(userId, 'GET', '/api/v1/projects/abc/live')).status).toBe(400);
});

// Catches: presence that follows a path outside the worktree, a Grep or Glob over many files shown
// as reading one, a tool that is not presence recorded, a session with no worktree recorded, and
// the line of an edit lost. Presence is what the Editor draws in the explorer, so each is visible.
test('tool calls become presence, and only the ones inside the session worktree on one file', async () => {
  const project = await freshProject();
  const { toolObserverFor } = await import('../modules/liveWork/ingest');
  const worktree = await freshWorktree(project, true);
  const lonely = await freshWorktree(project, false);
  await freshWorktree(project, true);
  const observer = toolObserverFor(worktree.sessionId ?? '');
  const calls: Array<[string, unknown]> = [
    ['Read', { file_path: join(worktree.path, 'src/b.ts') }],
    [
      'Edit',
      { file_path: join(worktree.path, 'src/a.ts'), old_string: 'five', new_string: 'FIVE' },
    ],
    ['Write', { file_path: join(worktree.path, 'fresh/new.ts'), content: 'x\n' }],
    ['Read', { file_path: '/etc/passwd' }],
    ['Read', { file_path: join(lonely.path, 'src/a.ts') }],
    ['Grep', { pattern: 'x', path: join(worktree.path, 'src') }],
    ['Grep', { pattern: 'x', path: join(worktree.path, 'keep.md') }],
    ['Glob', { pattern: '**/*.ts' }],
    ['Bash', { command: 'cat src/a.ts' }],
  ];
  calls.forEach(([name, input], at) => {
    observer.call(name, `call-${at}`, input);
  });

  const seen = await until(async () => {
    const { presence } = (await live(project)).json;
    return presence.length === 4 ? presence : undefined;
  });

  const summary = seen.map(
    (entry: { path: string; kind: string; line: number | null; agentName: string }) =>
      `${entry.kind} ${entry.path} ${entry.line ?? '-'} ${entry.agentName}`,
  );
  expect(summary.sort()).toEqual([
    'editing fresh/new.ts 1 Backend Engineer',
    'editing src/a.ts 5 Backend Engineer',
    'reading keep.md - Backend Engineer',
    'reading src/b.ts - Backend Engineer',
  ]);
  expect(seen[0]).toMatchObject({ worktreeId: worktree.id, sessionId: worktree.sessionId });
});

// Catches: presence kept past its hold in the snapshot (the client expires its own copy, but a
// reconnecting client would be handed a stale entry as live).
test('the snapshot drops presence past its hold: editing 15 s, reading 8 s', async () => {
  const project = await freshProject();
  const { recordPresence, heldPresence } = await import('../modules/liveWork/presenceStore');
  const worktree = await freshWorktree(project, true);
  const now = Date.now();
  const entry = (
    kind: 'reading' | 'editing',
    ago: number,
  ): Parameters<typeof recordPresence>[0] => ({
    worktreeId: worktree.id,
    sessionId: worktree.sessionId ?? '',
    agentName: 'Backend Engineer',
    path: `${kind}.ts`,
    kind,
    line: null,
    at: new Date(now - ago).toISOString(),
  });
  recordPresence(entry('reading', 7_000), now);
  recordPresence(entry('editing', 10_000), now);
  expect(heldPresence([worktree.id], now).map((held) => held.kind)).toEqual(['editing', 'reading']);

  expect(heldPresence([worktree.id], now + 2_000).map((held) => held.kind)).toEqual(['editing']);
  expect(heldPresence([worktree.id], now + 6_000)).toEqual([]);
});

// Catches: the feed leaking to a connection that did not watch, or to another user's (the project's
// channel is joined only after the project is checked), and a watch that never ends.
test('liveWatch answers the owner, refuses another user and a missing project, and ends with the connection', async () => {
  const { projectId } = await freshProject();
  const { watchersOf } = await import('../modules/liveWork/liveWork');
  const owner = h.connect(userId);
  const stranger = h.connect(otherUserId);
  await owner.opened;
  await stranger.opened;

  owner.send({ type: 'liveWatch', projectId });
  stranger.send({ type: 'liveWatch', projectId });
  owner.send({ type: 'liveWatch', projectId: 999_999 });

  expect(await owner.next((message) => message.type === 'liveWatching')).toEqual({
    type: 'liveWatching',
    projectId,
  });
  await stranger.next((message) => message.type === 'error');
  await owner.next((message) => message.type === 'error');
  expect(stranger.received.some((message) => message.type === 'liveWatching')).toBe(false);
  expect(watchersOf(projectId)).toBe(1);

  owner.send({ type: 'liveWatch', projectId });
  await Bun.sleep(50);
  expect(watchersOf(projectId)).toBe(1);
  await owner.close();
  await until(async () => (watchersOf(projectId) === 0 ? true : undefined));
  await stranger.close();
});

// Catches: an agent's write not reaching a watching client (presence, the changed file), the meter
// not counting it, no collisions message when a second worktree touches the same file, and a write
// by a shell (no tool call) never found by the folder watch.
test('a watching client gets presence, the changed file, the meter and collisions as work happens', async () => {
  const project = await freshProject();
  const { projectId } = project;
  const { toolObserverFor } = await import('../modules/liveWork/ingest');
  const first = await freshWorktree(project, true);
  const second = await freshWorktree(project, true);
  const client = h.connect(userId);
  await client.opened;
  client.send({ type: 'liveWatch', projectId });
  await client.next((message) => message.type === 'liveWatching');
  // the first read of both worktrees settles: they are clean
  await client.next(
    (message) => message.kind === 'worktreeLive' && message.row.worktreeId === first.id,
  );

  const file = join(first.path, 'src/a.ts');
  const observer = toolObserverFor(first.sessionId ?? '');
  observer.call('Edit', 'edit-1', { file_path: file, old_string: 'two', new_string: 'TWO' });
  await write(first.path, { 'src/a.ts': BASE_FILES['src/a.ts'].replace('two', 'TWO') });
  observer.result('edit-1');

  const presence = await client.next((message) => message.type === 'presence');
  expect(presence.entry).toMatchObject({
    worktreeId: first.id,
    path: 'src/a.ts',
    kind: 'editing',
    line: 2,
    agentName: 'Backend Engineer',
  });
  const changed = await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === first.id &&
      message.row.files.length === 1,
  );
  expect(changed.row.files).toEqual([
    { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, baseRanges: [[2, 2]] },
  ]);
  expect(changed.row.writesPerMinute.at(-1)).toBe(1);

  // a shell write (a formatter, sed): no tool call, found by the folder watch
  await write(second.path, { 'src/a.ts': BASE_FILES['src/a.ts'].replace('seven', 'SEVEN') });
  const polled = await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === second.id &&
      message.row.files.length === 1,
  );
  expect(polled.row.writesPerMinute.reduce((sum: number, count: number) => sum + count, 0)).toBe(1);
  const collisions = await client.next((message) => message.type === 'collisions');
  expect(collisions).toEqual({
    type: 'collisions',
    projectId,
    collisions: [
      { path: 'src/a.ts', worktreeIds: [first.id, second.id], overlap: 'differentLines' },
    ],
  });
  await client.close();
});

// Catches: work no tool call announces (an owner's edit in VS Code, a new folder, a moved base, a worktree
// made while watched) waiting for a poll that no longer exists. Each step below is an event: a write
// in a watched folder, a file in a folder made after the watch armed, a ref written by the base's landing, and a
// row written to the worktrees table.
test('a watching client hears of shell edits, new folders, a moved base and new worktrees with no poll', async () => {
  const project = await freshProject();
  const { projectId } = project;
  const owned = await freshWorktree(project, false);
  const client = h.connect(userId);
  await client.opened;
  client.send({ type: 'liveWatch', projectId });
  await client.next((message) => message.type === 'liveWatching');
  const settled = await client.next(
    (message) => message.kind === 'worktreeLive' && message.row.worktreeId === owned.id,
  );
  expect(settled.row.files).toEqual([]);

  await write(owned.path, { 'src/a.ts': BASE_FILES['src/a.ts'].replace('one', 'ONE') });
  const edited = await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === owned.id &&
      message.row.files.length === 1,
  );
  expect(edited.row.files[0]).toMatchObject({ path: 'src/a.ts', status: 'modified' });

  await write(owned.path, { 'fresh/deep/new.ts': 'made\n' });
  const grown = await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === owned.id &&
      message.row.files.length === 2,
  );
  expect(grown.row.files.map((file: { path: string }) => file.path)).toContain('fresh/deep/new.ts');
  await write(owned.path, { 'fresh/deep/more.ts': 'later\n' });
  await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === owned.id &&
      message.row.files.length === 3,
  );

  await git(owned.path, ['commit', '-qam', 'committed']);
  const tip = await git(owned.path, ['rev-parse', 'HEAD']);
  // the base lands the branch's commit (as a merge into main would): only a ref is written, no file
  await git(project.repoDir, ['update-ref', 'refs/heads/main', tip]);
  const landed = await client.next(
    (message) =>
      message.kind === 'worktreeLive' &&
      message.row.worktreeId === owned.id &&
      message.row.files.length === 2 &&
      !message.row.files.some((file: { path: string }) => file.path === 'src/a.ts'),
  );
  expect(landed.row.files.map((file: { path: string }) => file.path).toSorted()).toEqual([
    'fresh/deep/more.ts',
    'fresh/deep/new.ts',
  ]);

  const second = await freshWorktree(project, true);
  await client.next(
    (message) => message.kind === 'worktreeLive' && message.row.worktreeId === second.id,
  );
  await client.close();
});
