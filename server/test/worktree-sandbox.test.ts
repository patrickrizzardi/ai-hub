import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

/*
 * The seam a session's worktree, and a project's shared folder, run on: an agent confined to its
 * worktree by the real sandbox
 * (modules/claude/confine.ts), with the hub's repository the worktree is checked out of mounted
 * read-only beside it. The program run inside is a stand-in for the CLI, a shell script that runs
 * git in the worktree, tries to write the repository and to reach another session's worktree and
 * another project's repository, and writes what happened into the worktree. The worktrees are made
 * by the hub's own git (git/repoGit.ts), from a local repository standing in for GitHub.
 *
 * The last tests are real launches: a message to a session, through dispatch, sessionPlace
 * (worktrees/store.ts placeOf, or the project's shared folder), buildRunOptions and the real
 * startTurn, the real SDK spawning through confinedSpawn, with the SDK's CLI binary swapped for a
 * stand-in (as in agent-env.test.ts) that records where it runs and what it can reach: in a worktree
 * by writing a file there, in the read-only shared folder on its stderr, which the hub logs when the
 * stand-in exits with an error.
 *
 * High tier (the sandbox's boundary). Found by running it: git status, diff and log work read-only
 * with nothing set (git skips its optional index refresh when it cannot lock the index, so
 * GIT_OPTIONAL_LOCKS is not needed), and add, commit and a write into the repository fail in the
 * kernel.
 */

let h: Harness;
let scratch = '';
let repoDir = '';
let otherRepo = '';
let worktree = '';
let sibling = '';
let standIn = '';
// the SDK's resume directories of this run and of another run, each with one saved tool result
let resumeDir = '';
let otherRunResumeDir = '';
const TOOL_RESULT_FILE = 'projects/ws/session/tool-results/result.txt';
const hubPackageJson = join(import.meta.dir, '..', '..', 'package.json');
// the CLI the SDK starts in the real launch
let cliStandIn = '';

// the module's own, taken before the mock replaces the binding
const realStartup = sdk.startup;

// project ids no row of this run reaches, for the repositories the confinement tests make by hand
const PROJECT = 900_001;
const OTHER_PROJECT = 900_002;

type RepoGit = ReturnType<typeof import('../modules/git/repoGit').createRepoGit>;
let repoGit: RepoGit;

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (args: Parameters<typeof sdk.startup>[0]) =>
      realStartup({
        ...args,
        options: { ...args?.options, pathToClaudeCodeExecutable: cliStandIn },
      }),
  }));
  h = await startHarness();
  scratch = h.outsideRoot;
  const origin = join(scratch, 'github', 'o');
  await mkdir(origin, { recursive: true });
  const seed = join(scratch, 'seed');
  await git(scratch, ['init', '--quiet', '--initial-branch=main', seed]);
  await writeFile(join(seed, 'a.txt'), 'one\n');
  await git(seed, ['add', 'a.txt']);
  await git(seed, ['commit', '--quiet', '-m', 'one']);
  await git(scratch, ['clone', '--quiet', '--bare', seed, join(origin, 'r.git')]);
  const { createRepoGit } = await import('../modules/git/repoGit');
  const { newWorktreePath, repoPath, reposRoot } = await import('../modules/worktrees/paths');
  repoGit = createRepoGit({
    remoteBase: `file://${join(scratch, 'github')}`,
    allowProtocol: 'file',
  });
  repoDir = repoPath(PROJECT);
  otherRepo = repoPath(OTHER_PROJECT);
  await mkdir(reposRoot(), { recursive: true });
  for (const dir of [repoDir, otherRepo]) {
    await repoGit.ensureRepo(dir);
    await repoGit.fetch(dir, 'o/r', 'unused');
  }
  worktree = newWorktreePath();
  await repoGit.addWorktree(repoDir, worktree, 'agent/x', 'refs/remotes/origin/main');
  await writeFile(join(worktree, 'a.txt'), 'two\n');
  // another session's worktree of the same project
  sibling = newWorktreePath();
  await repoGit.addWorktree(repoDir, sibling, 'agent/y', 'refs/remotes/origin/main');
  resumeDir = join(tmpdir(), `claude-resume-${crypto.randomUUID()}`);
  otherRunResumeDir = join(tmpdir(), `claude-resume-${crypto.randomUUID()}`);
  for (const dir of [resumeDir, otherRunResumeDir]) {
    await mkdir(join(dir, 'projects/ws/session/tool-results'), { recursive: true });
    await writeFile(join(dir, TOOL_RESULT_FILE), 'saved tool result\n');
  }
  standIn = join(scratch, 'stand-in');
  await writeFile(
    standIn,
    [
      '#!/bin/sh',
      'out="$(pwd)/.sandbox-out"',
      'run() { printf "%s: " "$1" >> "$out"; shift; "$@" > /dev/null 2>&1; echo $? >> "$out"; }',
      'run status git status --porcelain',
      'run diff git diff --quiet',
      'run log git log -1',
      'git status --porcelain >> "$out"',
      'run add git add a.txt',
      'run commit git -c user.name=x -c user.email=x@x commit -qam two',
      `run write touch '${repoDir}/planted'`,
      `run workspaces ls '${h.workspaceRoot}'`,
      `run sibling-read cat '${sibling}/a.txt'`,
      `run sibling-write touch '${sibling}/planted'`,
      `run other-repo ls '${otherRepo}'`,
      'run working-folder-read cat a.txt',
      `run tool-results-read cat '${join(resumeDir, TOOL_RESULT_FILE)}'`,
      `run other-run-tool-results-read cat '${join(otherRunResumeDir, TOOL_RESULT_FILE)}'`,
      `run hub-tree-read cat '${hubPackageJson}'`,
    ].join('\n'),
  );
  await chmod(standIn, 0o755);
  cliStandIn = join(scratch, 'claude-stand-in');
  await writeFile(cliStandIn, '#!/bin/sh\n');
  await chmod(cliStandIn, 0o755);
});

afterAll(async () => {
  await Promise.all([
    rm(resumeDir, { recursive: true, force: true }),
    rm(otherRunResumeDir, { recursive: true, force: true }),
  ]);
  await h.stop();
});

const launch = async (
  cwd: string,
  gitDir: string | undefined,
  readOnly = false,
): Promise<number | null> => {
  const { confinedSpawn } = await import('../modules/claude/confine');
  const child = confinedSpawn(cwd, {
    readOnly,
    token: 'unused',
    ...(gitDir === undefined ? {} : { gitDir }),
  })({
    command: standIn,
    args: [],
    cwd,
    env: {
      PATH: Bun.env['PATH'] ?? '',
      HOME: join(scratch, 'home'),
      CLAUDE_CONFIG_DIR: resumeDir,
    },
    signal: new AbortController().signal,
  });
  return new Promise((resolve) => {
    child.on('exit', (code) => {
      resolve(code);
    });
  });
};

// Bug caught (read lines): the CLI's Read, which every agent holding a tool is granted, reaching
// past the sandbox (another run's saved tool results, the hub's own tree), or unable to open the
// agent's own folder or its run's tool-results folder, where an over-long tool result is saved.
// Bug caught: git unusable inside (the agent sees no status, diff or log of its own work); the
// agent able to write commits, the index or anything in the repository, or to see the workspaces;
// or the sandbox mounting more of WORKTREES_ROOT than this worktree and its own repository, so a
// session reads or writes another session's worktree or another project's repository.
test('inside the sandbox, git reads the worktree and nothing writes the repository', async () => {
  expect(await launch(worktree, repoDir)).toBe(0);
  const lines = (await readFile(join(worktree, '.sandbox-out'), 'utf8')).trim().split('\n');
  expect(lines).toEqual([
    'status: 0',
    'diff: 1',
    'log: 0',
    ' M a.txt',
    '?? .sandbox-out',
    'add: 128',
    'commit: 128',
    'write: 1',
    'workspaces: 2',
    'sibling-read: 1',
    'sibling-write: 1',
    'other-repo: 2',
    'working-folder-read: 0',
    'tool-results-read: 0',
    'other-run-tool-results-read: 1',
    'hub-tree-read: 1',
  ]);
});

// Bug caught: a worktree run without its repository (git then fails), a repository mounted beside
// a scratch folder, one that is not a project's repository under WORKTREES_ROOT, or a project's
// shared folder mounted read-write (every session without a worktree could then write it).
test.each([
  [
    'a worktree without its repository',
    (): [string, string | undefined, boolean] => [worktree, undefined, false],
    'runs with its project',
  ],
  [
    'a repository beside a scratch folder',
    (): [string, string | undefined, boolean] => [
      join(h.workspaceRoot, '.scratch', crypto.randomUUID()),
      repoDir,
      false,
    ],
    'runs with its project',
  ],
  [
    'a repository outside .repos',
    (): [string, string | undefined, boolean] => [
      worktree,
      join(scratch, 'github', 'o', 'r.git'),
      false,
    ],
    'runs with its project',
  ],
  [
    'a shared folder asked for read-write',
    (): [string, string | undefined, boolean] => [
      join(h.workspaceRoot, crypto.randomUUID()),
      repoDir,
      false,
    ],
    'only ever mounted read-only',
  ],
])('refused before anything starts: %s', async (_name, place, refusal) => {
  const [cwd, gitDir, readOnly] = place();
  await expect(launch(cwd, gitDir, readOnly)).rejects.toThrow(refusal);
});

// Bug caught: a session's live worktree not reaching its turn's launch (placeOf's answer dropped
// in dispatch, buildRunOptions or startTurn), so the turn runs in the project's shared folder, or
// in the worktree without its repository mounted beside it (git broken inside), the worktree not
// writable (the session could change nothing at all), or with the project's folder still mounted;
// the worktree not at /work/repo (the stable path the project cache's .cache hits need) or no
// longer at its host path (a resumed session's old paths, and the path git recorded, break).
test("a session's turn launches in its worktree, its repository read-only beside it", async () => {
  const { default: Session } = await import('../database/models/Session');
  const { default: Worktree } = await import('../database/models/Worktree');
  const { default: Project } = await import('../database/models/Project');
  const { newWorktreePath, repoPath } = await import('../modules/worktrees/paths');
  const { dispatch } = await import('../modules/sessions/dispatch');
  const { runningTurn } = await import('../modules/sessions/turns');
  const userId = await h.newUser();
  const accountId = await h.newAccount(userId);
  const projectId = await h.newProject(userId, 'Shop');
  const workspace = (await Project.findByPk(projectId))?.workspacePath ?? '';
  const agentId = await h.newAgent(userId, { name: 'Coder', projectIds: [projectId] });
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId, userId, agentId, projectId });
  await storeConversationMarker(sessionId);
  const ownRepo = repoPath(projectId);
  await repoGit.ensureRepo(ownRepo);
  await repoGit.fetch(ownRepo, 'o/r', 'unused');
  const path = newWorktreePath();
  await repoGit.addWorktree(ownRepo, path, 'agent/launch', 'refs/remotes/origin/main');
  await Worktree.create({
    userId,
    projectId,
    sessionId,
    branch: 'agent/launch',
    baseBranch: 'main',
    path,
  });
  await writeFile(
    cliStandIn,
    [
      '#!/bin/sh',
      'out="$(pwd)/.launch-out"',
      'run() { printf "%s: " "$1" >> "$out"; shift; "$@" > /dev/null 2>&1; echo $? >> "$out"; }',
      'printf "cwd: %s\\n" "$(pwd)" >> "$out"',
      'run branch git symbolic-ref --short HEAD',
      'run worktree-write sh -c "echo two >> a.txt"',
      `run repo-write touch '${ownRepo}/planted'`,
      `run workspace ls '${workspace}'`,
      `run host-path test -f '${path}/a.txt'`,
    ].join('\n'),
  );
  // the owner's socket: the agent's row pushed idle again is the last thing the turn's end does
  const socket = h.connect(userId);
  await socket.opened;
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await dispatch({
      userId,
      sessionId,
      text: 'hello',
      skipRelevance: true,
      attach: () => () => undefined,
    }).catch(() => undefined);
    await runningTurn(sessionId)?.done.catch(() => undefined);
    await socket.next(
      (message: { type?: string; kind?: string; row?: { id?: number; live?: boolean } }) =>
        message.type === 'rowUpdated' &&
        message.kind === 'agent' &&
        message.row?.id === agentId &&
        message.row.live === false,
    );
  } finally {
    error.mockRestore();
    await socket.close();
  }
  expect((await readFile(join(path, '.launch-out'), 'utf8')).trim().split('\n')).toEqual([
    'cwd: /work/repo',
    'branch: 0',
    'worktree-write: 0',
    'repo-write: 1',
    'workspace: 2',
    'host-path: 0',
  ]);
});

/*
 * A turn of a session with no worktree, in a project on the hub's layout whose default branch has
 * a.txt, through the real launch; answers what the stand-in printed on its stderr, one line per
 * command, which the hub logs (confine.ts) when it exits with an error, as it always does here.
 */
const sharedRun = async (
  commands: Array<string>,
): Promise<{ lines: Array<string>; path: string; repo: string }> => {
  const { default: Session } = await import('../database/models/Session');
  const { repoPath } = await import('../modules/worktrees/paths');
  const { withProjectLock } = await import('../modules/worktrees/lock');
  const { repoProjectOf } = await import('../modules/worktrees/project');
  const { syncShared } = await import('../modules/worktrees/shared');
  const { dispatch } = await import('../modules/sessions/dispatch');
  const { runningTurn } = await import('../modules/sessions/turns');
  const userId = await h.newUser();
  const accountId = await h.newAccount(userId);
  const project = await h.newHubProject(userId, 'Shared');
  const repo = repoPath(project.id);
  await commitToBranch(repo, 'main', { 'a.txt': 'one\n' });
  await withProjectLock(project.id, async () =>
    syncShared(await repoProjectOf(userId, project.id)),
  );
  const agentId = await h.newAgent(userId, { name: 'Reader', projectIds: [project.id] });
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId, userId, agentId, projectId: project.id });
  await storeConversationMarker(sessionId);
  await writeFile(
    cliStandIn,
    [
      '#!/bin/sh',
      'run() { name="$1"; shift; "$@" > /dev/null 2>&1; echo "$name: $?" >&2; }',
      ...commands,
      'exit 3',
    ].join('\n'),
  );
  // the hub's log line of the stand-in's exit, the moment the hub writes it
  const prefix = `Agent process in ${project.workspacePath} exited with 3:`;
  const exited = Promise.withResolvers<string>();
  const error = spyOn(console, 'error').mockImplementation((...args: Array<unknown>) => {
    const line = args.map(String).join(' ');
    if (line.startsWith(prefix)) exited.resolve(line);
  });
  let exit = '';
  try {
    await dispatch({
      userId,
      sessionId,
      text: 'hello',
      skipRelevance: true,
      attach: () => () => undefined,
    }).catch(() => undefined);
    await runningTurn(sessionId)?.done.catch(() => undefined);
    exit = await exited.promise;
  } finally {
    error.mockRestore();
  }
  const lines = exit
    .slice(prefix.length)
    .trim()
    .split('\n')
    .map((line) => line.trim());
  return { lines, path: project.workspacePath, repo };
};

// Bug caught: a session with no worktree able to write its project's shared folder (a file created
// or changed there, by Bash or by the Write tool, which land on the same mount) or to commit with
// its own git, so work lands where the hub's repository never sees it. High tier (the sandbox's
// boundary, through the real launch).
test('a session with no worktree can neither change a file of the shared folder nor commit there', async () => {
  const { lines, repo } = await sharedRun([
    'run create touch planted',
    'run modify sh -c "echo two >> a.txt"',
    'run commit git -c user.name=x -c user.email=x@x commit --allow-empty -qm x',
    'run branch git branch planted',
  ]);
  expect(lines).toEqual(['create: 1', 'modify: 2', 'commit: 128', 'branch: 128']);
  const { repoGit } = await import('../modules/git/repoGit');
  expect(await repoGit.tipOf(repo, 'refs/heads/planted')).toBeNull();
});

// Bug caught: the shared folder's repository not mounted beside it (or mounted at another path), so
// git log, status and diff fail there and an agent cannot read the project's history without a
// worktree. High tier (the sandbox's boundary, through the real launch).
test('git log, status and diff work read-only in the shared folder', async () => {
  const { lines } = await sharedRun([
    'run log git log -1 --format=%s',
    'run status git status --porcelain',
    'run diff git diff --quiet',
    'git status --porcelain | sed "s/^/porcelain: /" >&2',
  ]);
  expect(lines).toEqual(['log: 0', 'status: 0', 'diff: 0']);
});
