import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Writable } from 'node:stream';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { baseEnv, configEnv, run } from '../git/git';
import type { GitResult } from '../git/git';
import { HARDENED } from '../git/repoGitRun';
import { isScratchPath, isWorkspacePath } from '../projects/workspace';
import {
  bwrapBinary,
  lowPriorityBwrap,
  dropScratch,
  newScratch,
  REACH_SOCKET_INSIDE,
  sandboxArgs,
  systemArgs,
} from '../sandbox/bwrap';
import { checkServiceRoutes, openEgress } from '../sandbox/egress';
import { projectCacheMounts } from '../sandbox/projectCache';
import type { ProjectCacheLaunch } from '../sandbox/projectCache';
import { sandboxCwdOf } from '../sandbox/worktreeMount';
import type { Egress, ServiceRoute } from '../sandbox/egress';
import { isRepoPath, isWorktreePath } from '../worktrees/paths';
import { forgetRunPid, noteRunPid } from '../resourceUsage/runPids';
import { forgetRunScratch, noteRunScratch } from './runScratch';
import type { RunScratch } from './runScratch';
import { NO_REDACTION } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
import { IDLE_PROGRAM_DIR, installIdleScripts } from '../bashIdle/launch';
import { heavyBinds, installLaunchHeavyGate } from '../heavyGate/launch';
import { launchLayout, makeLaunchHome, NO_TOOLCHAINS } from '../toolchains/launch';
import type { LaunchLayout, LaunchToolchains } from '../toolchains/launch';

// cspell:words bwrap

/*
 * Runs the whole agent process (the Claude Code CLI the SDK spawns, every tool it runs in-process
 * and every shell command it starts) inside bubblewrap, with the recipe in sandbox/bwrap.ts, so what
 * the agent can reach is decided by the kernel's mount, PID and network namespaces, not by tool
 * settings. Handed to the SDK as its spawnClaudeCodeProcess hook (execute.ts).
 *
 * Inside, the agent sees:
 *  - its project's shared folder, at the same path as outside, and nothing else under the
 *    workspaces root, always read-only: a launch there that does not ask for read-only is refused
 *    (sessions/runOptions.ts asks for it), so a write into the shared folder fails in the kernel
 *    whatever tool attempts it, Bash and its git included, and writing anything in a project takes
 *    a worktree. Once the folder is the hub's checkout of the project's hub repository
 *    (worktrees/shared.ts), that repository (gitDir, WORKTREES_ROOT/.repos/<project>.git) is
 *    mounted read-only beside it, so git log, status and diff work there and write nothing. A
 *    session with no project runs in its scratch folder (projects/workspace.ts): that folder alone,
 *    read-write unless the launch asks otherwise (a consultant's, modeHook.ts), no project and no
 *    other session's folder. A session with a git worktree (worktrees/) runs in that worktree
 *    instead, read-write, with the hub's repository it is checked out of (gitDir) read-only beside
 *    it: git status, diff and log work inside, and nothing the agent does can write a commit, a
 *    branch, a hook or a config of that repository (the hub's git tools do those). No project
 *    workspace and no other worktree is there;
 *  - /usr (with the /bin, /lib, /lib64, /sbin links) and /etc read-only: the toolchain (bun, git,
 *    the shells) and TLS certificates;
 *  - the CLI binary itself, read-only, at its own path; the rest of the hub's tree is absent;
 *  - each toolchain install its project picks and the launch could mount, read-only at its own
 *    path (/toolchains/<name>/<version>), and, in a writable launch (a worktree or a scratch
 *    folder), that project's cache folder for each, read-write at its own path
 *    (/toolchains/.cache/<projectId>/<name>); no other version, toolchain or project's cache and
 *    nothing else of the volume. A read-only launch's caches are folders in its own HOME. The
 *    launch's PATH puts the installs' programs first (toolchains/launch.ts launchLayout);
 *  - the idle watch's program (bashIdle/run), read-only at its own path, run by hub-run and hub-wait,
 *    two scripts in HOME/.hub-bin that go first on PATH (bashIdle/launch.ts);
 *  - its own HOME and /tmp, fresh per launch (below);
 *  - a fresh /proc for a new PID namespace, so no process outside the launch is visible, the hub
 *    and its environment included;
 *  - nothing else, and the sandbox's own root is read-only, so a write outside the project, HOME,
 *    /tmp and a writable launch's toolchain caches fails.
 * The network is the sandbox's own, with only a loopback, and the one way out is the launch's
 * egress (sandbox/egress.ts, proven by server/test/sandbox-egress.test.ts): HTTP and HTTPS to
 * public hosts through the proxy the relay names in HTTPS_PROXY and the rest, and each service the
 * caller allows on its own 127.0.0.1 port. The hub's HTTP API, the compose services, the host and
 * every private address are out of reach, and a tool that ignores the proxy variables has no
 * network at all (there is no DNS inside). The OS user stays the same (bun).
 *
 * The Claude account's OAuth token is handed to this hook by the caller (execute.ts reads it from
 * the secrets store for the turn's account) and reaches the CLI on file descriptor 3
 * (CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR), never in any environment: every process in the sandbox
 * is the same user, so a shell command could otherwise read it from the environment of bwrap or of
 * the CLI through /proc. The CLI drains the descriptor at start. A CLAUDE_CODE_OAUTH_TOKEN that
 * arrives in the environment anyway is dropped.
 *
 * The environment the SDK hands over (the `env` option, which replaces the hub's own) passes
 * through bwrap and the relay unchanged: bwrap is not told to clear it, and nothing adds to it but
 * the toolchains' variables and PATH here, the descriptor's variable here, and the proxy variables
 * in the relay, which override any given ones. The toolchains' variables come after the project's
 * secrets and never include one the confinement owns (HOME, TMPDIR, PATH, the proxy variables:
 * toolchains/definition.ts mayLaunchSet); PATH is the toolchains' folders ahead of the one given.
 * That is how a project's secrets and toolchains reach the agent, its shell commands included
 * (execute.ts; proven by server/test/agent-env.test.ts and server/test/toolchains-launch.test.ts).
 *
 * HOME and /tmp are two directories of a per-launch scratch directory under the hub's temp dir,
 * removed when the process exits, read-only folders the agent left in it included (bwrap.ts
 * dropScratch); the egress sockets are a third (net), closed and removed with it. While the process
 * runs, the hub notes where the two are for its session (runScratch.ts), so share_image can read an
 * image the agent saved in its /tmp or HOME. The toolchains'
 * versioned names and a read-only launch's caches are folders the hub makes in HOME before the
 * start (HOME/.toolchains), so they go with it. HOME keeps its path inside: the SDK's transcript mirror matches
 * the CLI's transcript paths against the hub's own `$HOME/.claude`, so a different path inside
 * would silently drop every mirrored entry. On a resume the SDK points CLAUDE_CONFIG_DIR at a
 * directory it wrote the stored transcript to (with copies of the hub's ~/.claude.json and
 * ~/.claude/settings.json); that one directory is bound in at its own path.
 *
 * Fails closed: a cwd that is neither a workspace, a session's scratch folder nor a worktree, a
 * workspace that is not asked for read-only, a worktree without its repository, a repository beside
 * a scratch folder, a repository that is not a project's under WORKTREES_ROOT, or a
 * CLAUDE_CONFIG_DIR that is not the SDK's resume directory, throws before anything starts, and if bwrap cannot build the sandbox it exits before
 * the CLI runs, which the SDK reports as a failed start. Nothing here ever starts the CLI without
 * bwrap.
 *
 * Needs the container settings in compose.yml (security_opt): without them bwrap cannot create
 * its namespaces.
 */

// Last bytes of the process's stderr kept for the log when it exits with an error.
const STDERR_TAIL = 4096;

const RESUME_DIR_PREFIX = join(tmpdir(), 'claude-resume-');

const TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';
const TOKEN_FD_ENV = 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR';
const TOKEN_FD = 3;

/*
 * Keeps the end of a stream: the pipe must be read or the process blocks once it fills. Every chunk
 * is scrubbed as it arrives, through a stream redactor that holds back a tail that may be the start
 * of a value, and the tail is taken from the scrubbed text: a value the STDERR_TAIL cut would split
 * is replaced whole before any cut is made, so no part of it reaches the log. An editor's launch keeps
 * its server's output the same way (editor/launch.ts).
 */
export const tailOf = (stream: NodeJS.ReadableStream, redactor: Redactor): (() => string) => {
  const scrub = redactor.stream();
  let tail = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    tail = (tail + scrub.push(chunk)).slice(-STDERR_TAIL);
  });
  return () => (tail + scrub.flush()).slice(-STDERR_TAIL);
};

// The launch's egress sockets in <scratch>/net; the scratch is removed if they cannot be opened.
const egressIn = (scratch: string, services: ReadonlyArray<ServiceRoute>): Egress => {
  try {
    const dir = join(scratch, 'net');
    mkdirSync(dir);
    return openEgress(dir, services);
  } catch (error) {
    dropScratch(scratch);
    throw error;
  }
};

// PATH with `first` ahead of the given one, or the given one as it is when there is nothing to add.
export const pathWith = (
  first: ReadonlyArray<string>,
  given: string | undefined,
): string | undefined => {
  if (first.length === 0) return given;
  return [...first, ...(given ?? '').split(':').filter((dir) => dir !== '')].join(':');
};

/*
 * The spawn hook for one launch. cwd is the launch's project directory (resolveLaunchProject in
 * modules/projects/launch.ts), mounted read-only, or a no-project session's scratch folder; it must be
 * one of the two, so the hub's own tree can never be the writable directory; or a session's
 * worktree, with gitDir the repository it is checked out of (a shared folder may have one too).
 * readOnly mounts it read-only. token is
 * the Claude account's OAuth token, written to descriptor 3. redactor scrubs the user's secret
 * values from the process's stderr before any of it is kept for the log (secrets/redact.ts); none
 * scrubs nothing. services are the ones the agent may reach for this launch, each on its own
 * sandbox port (none when left out). toolchains are the project's toolchains this launch mounts
 * (toolchains/launch.ts prepareLaunchToolchains; none when left out).
 */
export interface Confinement {
  readOnly: boolean;
  token: string;
  redactor?: Redactor;
  // the repository a worktree cwd (required) or a shared-folder cwd (when it is the hub's checkout)
  // is checked out of (worktrees/paths.ts repoPath); refused beside a scratch folder
  gitDir?: string;
  services?: ReadonlyArray<ServiceRoute>;
  toolchains?: LaunchToolchains;
  projectCache?: ProjectCacheLaunch | null;
  // the session the agent runs for: its scratch is noted for the run's life (runScratch.ts)
  sessionId?: string;
}

// Refuses a launch whose folder is not a place an agent may run, as the header says.
const checkPlace = (cwd: string, readOnly: boolean, gitDir: string | undefined): void => {
  const worktree = isWorktreePath(cwd);
  const workspace = isWorkspacePath(cwd);
  if (!workspace && !isScratchPath(cwd) && !worktree) {
    throw new Error(
      'An agent can only run in a project workspace, its scratch folder or its worktree',
    );
  }
  if (workspace && !readOnly) {
    throw new Error("A project's shared folder is only ever mounted read-only");
  }
  const repoAllowed = worktree || workspace;
  if (
    (worktree && gitDir === undefined) ||
    (!repoAllowed && gitDir !== undefined) ||
    (gitDir !== undefined && !isRepoPath(gitDir))
  ) {
    throw new Error(
      "A worktree runs with its project's repository beside it, a shared folder may, and nothing else does",
    );
  }
};

// Makes what the launch puts in HOME (the toolchains' folders and links, hub-run and hub-wait) and
// returns the folder of the two scripts as the sandbox sees it; the scratch is removed if it fails.
const prepareLaunchHome = (
  layout: LaunchLayout,
  home: string,
  scratch: string,
  searchPath: string,
): string => {
  try {
    makeLaunchHome(layout, home, join(scratch, 'home'));
    const idleBin = installIdleScripts(join(scratch, 'home'), home);
    installLaunchHeavyGate(join(scratch, 'home'), home, searchPath);
    return idleBin;
  } catch (error) {
    dropScratch(scratch);
    throw error;
  }
};

export const confinedSpawn =
  (
    cwd: string,
    {
      readOnly,
      token,
      redactor = NO_REDACTION,
      gitDir,
      services = [],
      toolchains = NO_TOOLCHAINS,
      projectCache = null,
      sessionId,
    }: Confinement,
  ): ((options: SpawnOptions) => SpawnedProcess) =>
  ({ command, args, env, signal }) => {
    checkPlace(cwd, readOnly, gitDir);
    const home = env['HOME'];
    if (home === undefined || !isAbsolute(home)) {
      throw new Error('An agent needs an absolute HOME');
    }
    if (!isAbsolute(command)) {
      throw new Error('The Claude Code executable must be an absolute path');
    }
    const configDir = env['CLAUDE_CONFIG_DIR'];
    if (configDir !== undefined && !configDir.startsWith(RESUME_DIR_PREFIX)) {
      throw new Error('CLAUDE_CONFIG_DIR is not the SDK resume directory');
    }
    checkServiceRoutes(services);
    const layout = launchLayout(toolchains, home);
    const cwdAt = sandboxCwdOf(cwd);
    const cacheMounts = projectCacheMounts(projectCache, { cwd, cwdAt, readOnly });

    const { [TOKEN_ENV]: _dropped, PATH: givenPath, ...rest } = env;
    const pathAfterGiven = [givenPath, ...cacheMounts.path].filter(
      (dir) => dir !== undefined && dir !== '',
    );
    const scratch = newScratch('agent-');
    const idleBin = prepareLaunchHome(
      layout,
      home,
      scratch,
      pathWith(layout.path, pathAfterGiven.join(':')) ?? '',
    );
    // the token goes on descriptor 3, never in the environment (see the top of this file); the
    // toolchains' variables after the given ones, and hub-run and hub-wait, then the toolchains'
    // folders, first on PATH
    const path = pathWith(
      [idleBin, ...layout.path],
      pathAfterGiven.length === 0 ? undefined : pathAfterGiven.join(':'),
    );
    const childEnv = {
      ...rest,
      ...cacheMounts.env,
      ...layout.env,
      ...(path === undefined ? {} : { PATH: path }),
      [TOKEN_FD_ENV]: String(TOKEN_FD),
    };

    // the egress sockets, served in the hub's own network namespace and bound into the sandbox
    const egress = egressIn(scratch, services);
    const noted: RunScratch = {
      tmp: join(scratch, 'tmp'),
      home: { inside: home, outside: join(scratch, 'home') },
      ...(configDir === undefined ? {} : { resumeDir: configDir }),
    };
    if (sessionId !== undefined) noteRunScratch(sessionId, noted);
    const binds = [
      ...(configDir === undefined ? [] : [{ path: configDir, readOnly: false }]),
      { path: command, readOnly: true },
      // the idle watch's program, which hub-run and hub-wait in HOME/.hub-bin run
      { path: IDLE_PROGRAM_DIR, readOnly: true },
      // the repository a worktree or the shared folder is checked out of, read-only beside it
      ...(gitDir === undefined ? [] : [{ path: gitDir, readOnly: true }]),
      // the installs read-only, and a writable launch's project caches
      ...layout.binds,
      ...cacheMounts.binds,
      ...heavyBinds(),
    ];
    // by its absolute path: childEnv's PATH holds agent-writable folders (bwrap.ts bwrapBinary)
    const lowPriority = lowPriorityBwrap();
    const child = spawn(
      lowPriority.file,
      [
        ...lowPriority.leading,
        ...sandboxArgs({
          cwd,
          cwdAt,
          readOnly,
          network: egress.network,
          command,
          home,
          scratch,
          binds,
          reachSocket: REACH_SOCKET_INSIDE,
          insideProject: cacheMounts.insideProject,
        }),
        ...args,
      ],
      {
        cwd,
        env: childEnv,
        signal,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      },
    );
    projectCache?.attach(child);
    const tokenPipe = child.stdio[TOKEN_FD];
    if (tokenPipe instanceof Writable) {
      // a process that dies before reading closes the pipe; that failure is the exit's to report,
      // and an unhandled stream error here would take the hub down
      tokenPipe.on('error', () => undefined);
      tokenPipe.end(token);
    }
    const stderr = tailOf(child.stderr, redactor);
    // the resource sampler finds the run's process tree from this pid (resourceUsage/sampler.ts);
    // none when the spawn failed, which the 'error' event reports
    const runPid = child.pid;
    if (sessionId !== undefined && runPid !== undefined) noteRunPid(runPid, sessionId);
    // runs in an event handler, where a throw would take the hub down
    const cleanup = (): void => {
      if (runPid !== undefined) forgetRunPid(runPid);
      if (sessionId !== undefined) forgetRunScratch(sessionId, noted);
      egress.close();
      dropScratch(scratch);
    };
    child.once('error', cleanup);
    child.once('exit', (code) => {
      cleanup();
      if (code !== null && code !== 0) {
        console.error(`Agent process in ${cwd} exited with ${code}: ${stderr().trim()}`);
      }
    });
    return child;
  };

// What a confined git may take: no more than this, then it is stopped.
const CONFINED_GIT_TIMEOUT_MS = 5 * 60_000;
const CONFINED_GIT_CAP = 16 * 1024 * 1024;

/*
 * One git run on a repository the hub does not trust (a workspace folder an agent wrote, read by
 * the conversion, projects/convert.ts), inside bubblewrap with no network at all: the system
 * folders read-only, `readable` read-only and `writable` read-write at their own paths, a fresh
 * /tmp as HOME, and nothing else, so whatever that repository's config, hooks or files make git do
 * reaches only those paths. It runs with no system or global config, with every setting the hub's
 * own git runs with (repoGitRun.ts HARDENED: hooks, fsmonitor, ssh, filters' helpers, pagers and
 * editors off) at command-line rank, and with the file transport alone, for a push into a
 * repository the hub made. The answer is git.ts run's: exit code, stdout up to 16 MiB, stderr.
 */
export const confinedGit = async ({
  args,
  cwd,
  readable,
  writable = [],
}: {
  args: Array<string>;
  cwd: string;
  readable: Array<string>;
  writable?: Array<string>;
}): Promise<GitResult> => {
  const scratch = newScratch('git-');
  try {
    const prefix = [
      bwrapBinary(),
      ...systemArgs(),
      '--bind',
      join(scratch, 'tmp'),
      '/tmp',
      ...readable.flatMap((path) => ['--ro-bind', path, path]),
      ...writable.flatMap((path) => ['--bind', path, path]),
      '--remount-ro',
      '/',
      '--chdir',
      cwd,
      '--',
    ];
    return await run({
      args,
      prefix,
      cwd: scratch,
      env: {
        ...baseEnv({ allowProtocol: 'file' }),
        HOME: '/tmp',
        GIT_OPTIONAL_LOCKS: '0',
        ...configEnv([
          ...HARDENED,
          ['protocol.allow', 'never'],
          ['protocol.file.allow', 'always'],
          ['safe.directory', '*'],
        ]),
      },
      timeoutMs: CONFINED_GIT_TIMEOUT_MS,
      stdoutCap: CONFINED_GIT_CAP,
    });
  } finally {
    dropScratch(scratch);
  }
};
