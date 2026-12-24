import { spawn } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import { pathWith, tailOf } from '../claude/confine';
import { cliEnv } from '../claude/settings';
import { bwrapBinary, dropScratch, newScratch, sandboxArgs } from '../sandbox/bwrap';
import { openEgress } from '../sandbox/egress';
import type { Egress, ServiceRoute } from '../sandbox/egress';
import { SecretsError } from '../secrets/errors';
import type { Redactor } from '../secrets/redact';
import { projectEnvironment } from '../secrets/store';
import { loadRedaction, withLaunchValues } from '../secrets/userRedactor';
import { ServicesError } from '../services/errors';
import { serviceRuntime } from '../services/services';
import {
  launchLayout,
  makeLaunchHome,
  NO_TOOLCHAINS,
  prepareLaunchToolchains,
} from '../toolchains/launch';
import type { LaunchToolchains } from '../toolchains/launch';
import { rootBinds } from './access';
import type { BoundRoot } from './access';
import { presenceExtensionFolder } from './extension/build';
import {
  editorScratchRoot,
  editorServerRoot,
  presenceExtensionMount,
  projectExtensions,
  projectPresenceDir,
  projectPresenceFile,
  projectWorkspaceDir,
  projectWorkspaceFile,
} from './paths';
import { machineDir, seedSettings, userDataDir } from './settings';
import type { SettingsSync } from './settings';
import { tryConnectPinned } from './socket';

// cspell:words bwrap openvscode

/*
 * Starts one editor: openvscode-server for one project, with the project's worktrees as the roots of
 * its workspace, inside the same bubblewrap recipe an agent runs in (sandbox/bwrap.ts sandboxArgs,
 * unchanged), listening on a unix socket the hub's editor proxy reaches (proxy.ts) and nothing
 * else. Placement and every flag of one root were proven by .claude/spikes/editor-seam-findings.md
 * (placement A); several roots by .claude/spikes/editor-multiroot-findings.md.
 *
 * What the server gets is what an agent launch gets (claude/confine.ts, the same pieces): each root
 * at its own path, read-write or read-only as its access says (access.ts rootBinds: the kernel's
 * decision, since VS Code's readonly settings do not stop its terminal); the project's hub
 * repository read-only beside them, so git status, diff and log work in every root and every git
 * write (stage, commit, branch) fails in the kernel, the hub's own git tools being the one way to
 * write it (docs/design/ui-standards.md, "## Editor"); the project's typed secrets and its services'
 * variables in its environment, under the hub's PATH and HOME; the services on their sandbox ports
 * and public hosts over the egress proxy (sandbox/egress.ts), where Open VSX's extension downloads
 * go; and the project's toolchains (toolchains/launch.ts, a writable launch's layout, with its
 * persistent caches). On top of that it gets five paths of its own:
 *  - the VS Code server's install (paths.ts editorServerRoot), read-only;
 *  - the project's extensions folder (paths.ts projectExtensions), read-write and kept between
 *    launches, never another project's;
 *  - the folder of the project's workspace file (paths.ts projectWorkspaceDir), read-only: the hub
 *    wrote the file before the launch (editors.ts, workspace.ts) and is the only one to change it;
 *  - a folder of its scratch for its socket, read-write, since the server makes the socket file;
 *  - a folder of its scratch as its --user-data-dir, read-write, with its Machine folder bound
 *    again on top, so that folder is a mount point inside the sandbox and only the settings file in
 *    it can be swapped (settings.ts reads that file back without following a link). The hub writes
 *    the user's settings there before the server starts, reads them back while it runs and once
 *    more after it exits, before the scratch goes (settings.ts).
 * HOME, /tmp and the rest of the user-data folder are the launch's own and go with it, so whatever
 * else the server stores (an extension's global storage, its logs) starts fresh at every launch.
 * And two for live presence (docs/editor.md, "Live presence in VS Code"):
 *  - the folder of the project's presence file (paths.ts projectPresenceDir), read-only: the hub
 *    rewrites the file as presence changes (presence/presenceFeed.ts) and the extension reads it,
 *    named by HUB_PRESENCE_FILE in the server's environment;
 *  - the hub's presence extension (extension/build.ts), built from the repository and bound
 *    read-only over a folder of the server's own built-in extensions (paths.ts
 *    presenceExtensionMount), so it is a built-in the server loads at start and no code in the
 *    project can replace it. The image makes that folder (Dockerfile), because a mount point cannot
 *    be made inside the read-only bind of the server's install; a launch with no such folder fails
 *    and says so.
 *
 * The server runs with no connection token: its socket is reachable only from the hub's process and
 * from inside its own sandbox, and the proxy checks the caller before it forwards anything. It runs
 * under the base path /<launchId>, the unguessable id the proxy routes by. Workspace trust is off,
 * since the sandbox is the trust boundary and every worktree would otherwise open behind VS Code's
 * modal; SHELL is bash, which the integrated terminal opens (the image's login shell is sh). Its
 * reconnection grace time is RECONNECTION_GRACE_SECONDS rather than VS Code's 3 hours, well under
 * the hub's idle stop (editors.ts), since nothing else ever ends a disconnected window's extension
 * host.
 *
 * The launch is ready once the server answers its own page over the socket (through the pinned
 * connect, socket.ts). It fails, with every lease, hold, socket and scratch folder given back, when
 * the server exits first, does not answer within READY_WITHIN_MS, or the signal aborts. Once ready,
 * `ended` settles when the process exits for any reason, and stop() ends it: SIGTERM to bwrap, then
 * SIGKILL after STOP_GRACE_MS. bwrap's --die-with-parent ends the sandbox's every process with it,
 * and with the hub's own process.
 */

const READY_WITHIN_MS = 60_000;
const READY_POLL_MS = 50;
const STOP_GRACE_MS = 5_000;
export const RECONNECTION_GRACE_SECONDS = 300;
// the last bytes of the server's output written to the hub's log when it ends
const OUTPUT_LOGGED = 2000;
// one readiness request that gets no answer in this long is given up and asked again
const ANSWER_WITHIN_MS = 2_000;

export interface EditorLaunch {
  // the base path's id (editors.ts); never part of anything shown or logged
  launchId: string;
  userId: number;
  projectId: number;
  // the repository every root is checked out of
  gitDir: string;
  // the project's worktrees to bind, each with the access the kernel gives it (access.ts); not
  // empty, and already named in the workspace file the caller wrote (workspace.ts)
  roots: ReadonlyArray<BoundRoot>;
  // a stop while it starts: every wait ends at once and everything taken is given back
  signal: AbortSignal;
}

export interface RunningEditor {
  // the server's socket, for connectPinned only
  socket: string;
  // settles once the process has exited and everything the launch held is given back, with how it
  // ended, scrubbed of the user's secret values
  ended: Promise<string>;
  // ends it (see the header) and settles with ended; safe to call more than once
  stop: () => Promise<void>;
}

// A failure whose message is plain words for the owner: the reason an editor shows as failed.
export class EditorLaunchFailed extends Error {}

interface ProjectAccess {
  env: Record<string, string | undefined>;
  routes: ReadonlyArray<ServiceRoute>;
  redactor: Redactor;
  toolchains: LaunchToolchains;
  release: () => void;
}

/*
 * The project's secrets, services and toolchains for the launch, as an agent's turn takes them
 * (claude/turnAccess.ts, stopBeforeSpawn.ts), and the redactor for the server's output. A project
 * with no attachments never reaches the services module. The hub's PATH and HOME go last, so no
 * secret or service variable replaces them, and SHELL with them.
 */
const projectAccess = async (launch: EditorLaunch): Promise<ProjectAccess> => {
  const { userId, projectId, signal } = launch;
  const user = await loadRedaction(userId);
  const secrets = await projectEnvironment(userId, projectId);
  signal.throwIfAborted();
  const services =
    (await ServiceAttachment.count({ where: { projectId } })) === 0
      ? null
      : await serviceRuntime().projectRuntimeEnv(projectId, {
          consumer: 'sandbox',
          sessionId: null,
          signal,
        });
  for (const { service, version } of services?.skipped ?? []) {
    console.warn(
      `The editor of project ${projectId} runs with no ${service} ${version} variables: that attachment makes a database per session, and the editor has no session. Attach the service with project scope to use it from the editor.`,
    );
  }
  let toolchains: LaunchToolchains = NO_TOOLCHAINS;
  try {
    toolchains = await prepareLaunchToolchains({
      projectId,
      sessionId: `editor:project:${projectId}`,
      writable: true,
      signal,
    });
    const serviceEnv = services?.env ?? {};
    const both = Object.keys(serviceEnv).filter((name) => Object.hasOwn(secrets, name));
    if (both.length > 0) {
      throw new EditorLaunchFailed(
        `A project secret and a service variable share the names ${both.join(', ')}`,
      );
    }
    const hub = cliEnv();
    return {
      env: { ...secrets, ...serviceEnv, ...hub, SHELL: '/bin/bash' },
      routes: services?.routes ?? [],
      redactor:
        services === null
          ? user.redactor
          : withLaunchValues(user.entries, services.secretsForRedaction),
      toolchains,
      release: () => {
        services?.release();
        toolchains.release();
      },
    };
  } catch (error) {
    services?.release();
    toolchains.release();
    throw error;
  }
};

// The server's command line (its own Node, then server-main.js and its flags; see the header).
const serverArgs = (
  launch: EditorLaunch,
  socket: string,
  extensions: string,
  userData: string,
): { command: string; args: Array<string> } => {
  const root = editorServerRoot();
  return {
    command: join(root, 'node'),
    args: [
      join(root, 'out', 'server-main.js'),
      '--socket-path',
      socket,
      '--without-connection-token',
      '--server-base-path',
      `/${launch.launchId}`,
      '--default-workspace',
      projectWorkspaceFile(launch.projectId),
      '--extensions-dir',
      extensions,
      '--user-data-dir',
      userData,
      '--disable-workspace-trust',
      '--telemetry-level',
      'off',
      '--reconnection-grace-time',
      String(RECONNECTION_GRACE_SECONDS),
    ],
  };
};

// One request for the server's own page over the pinned socket: true once it answers below 500.
const answers = async (socket: string, launchId: string): Promise<boolean> =>
  new Promise((resolve) => {
    const pinned = tryConnectPinned(socket);
    if (pinned === null) {
      resolve(false);
      return;
    }
    pinned.on('error', () => undefined);
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      pinned.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => {
      done(false);
    }, ANSWER_WITHIN_MS);
    const asked = request(
      { createConnection: () => pinned, method: 'GET', path: `/${launchId}/` },
      (response) => {
        response.resume();
        done((response.statusCode ?? 500) < 500);
      },
    );
    asked.on('error', () => {
      done(false);
    });
    asked.end();
  });

const sleep = async (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

// What a launch has taken so far, given back once (giveBack) however it ends.
interface Taken {
  access: ProjectAccess | null;
  scratch: string | null;
  egress: Egress | null;
  settings: SettingsSync | null;
  given: boolean;
}

const giveBack = (taken: Taken): void => {
  if (taken.given) return;
  taken.given = true;
  taken.egress?.close();
  if (taken.scratch !== null) dropScratch(taken.scratch);
  taken.access?.release();
};

const ensureScratchRoot = (): string => {
  const root = editorScratchRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
};

/*
 * Everything the sandbox needs, made before it starts: the launch's scratch (HOME with its toolchain
 * folders, /tmp, the socket folder, the user-data folder with the user's settings), the egress
 * sockets, the project's extensions folder, and the bwrap arguments and environment. What it makes
 * is recorded in `taken` as it goes.
 */
const prepare = async (
  launch: EditorLaunch,
  access: ProjectAccess,
  taken: Taken,
): Promise<{
  socket: string;
  cwd: string;
  argv: Array<string>;
  env: Record<string, string | undefined>;
}> => {
  const home = access.env['HOME'];
  if (home === undefined) throw new Error("The hub's HOME is not set");
  const layout = launchLayout(access.toolchains, home);
  const { PATH: givenPath, ...rest } = access.env;
  const path = pathWith(layout.path, givenPath);
  const scratch = newScratch('editor-', ensureScratchRoot());
  taken.scratch = scratch;
  makeLaunchHome(layout, home, join(scratch, 'home'));
  const socketDir = join(scratch, 'sock');
  mkdirSync(socketDir, { mode: 0o700 });
  const netDir = join(scratch, 'net');
  mkdirSync(netDir);
  const egress = openEgress(netDir, access.routes);
  taken.egress = egress;
  taken.settings = await seedSettings(launch.userId, scratch);
  const extensions = projectExtensions(launch.projectId);
  // isolation is by bind, not by secrecy: 0700 keeps the hub's user the only reader outside
  mkdirSync(extensions, { recursive: true, mode: 0o700 });
  const socket = join(socketDir, 'editor.sock');
  const { command, args } = serverArgs(launch, socket, extensions, userDataDir(scratch));
  const { cwd, binds: rootsBound } = rootBinds(launch.roots);
  const presenceDir = projectPresenceDir(launch.projectId);
  mkdirSync(presenceDir, { recursive: true, mode: 0o700 });
  const presenceMount = presenceExtensionMount();
  if (statSync(presenceMount, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new EditorLaunchFailed(
      `The VS Code server's install has no ${presenceMount} folder to bind the presence extension onto; rebuild the hub's image (Dockerfile) or make the folder`,
    );
  }
  const binds = [
    { path: editorServerRoot(), readOnly: true },
    { path: await presenceExtensionFolder(), readOnly: true, at: presenceMount },
    { path: presenceDir, readOnly: true },
    { path: launch.gitDir, readOnly: true },
    { path: projectWorkspaceDir(launch.projectId), readOnly: true },
    ...rootsBound,
    { path: extensions, readOnly: false },
    { path: socketDir, readOnly: false },
    { path: userDataDir(scratch), readOnly: false },
    { path: machineDir(scratch), readOnly: false },
    ...layout.binds,
  ];
  const sandbox = sandboxArgs({
    cwd: cwd.path,
    readOnly: cwd.readOnly,
    network: egress.network,
    home,
    scratch,
    binds,
    command,
  });
  return {
    socket,
    cwd: cwd.path,
    argv: [...sandbox, ...args],
    env: {
      ...rest,
      ...layout.env,
      ...(path === undefined ? {} : { PATH: path }),
      HUB_PRESENCE_FILE: projectPresenceFile(launch.projectId),
    },
  };
};

interface Started {
  // how the process ended, once it has; null while it runs
  exited: () => string | null;
  ended: Promise<string>;
  stop: () => Promise<void>;
}

// Starts bwrap with the prepared sandbox; `onEnd` runs once the process has exited, and `ended`
// settles after it.
const start = (
  launch: EditorLaunch,
  { argv, cwd, env }: { argv: Array<string>; cwd: string; env: Record<string, string | undefined> },
  redactor: Redactor,
  onEnd: () => Promise<void>,
): Started => {
  // by its absolute path: env's PATH holds folders the project can write (bwrap.ts bwrapBinary);
  // descriptor 3 is where the relay hands an agent its token (sandbox/relay.ts), and an editor,
  // which has none, gets an empty pipe there
  const child = spawn(bwrapBinary(), argv, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
  });
  const { stdout, stderr } = child;
  const [, , , tokenPipe] = child.stdio;
  if (tokenPipe instanceof Writable) {
    tokenPipe.on('error', () => undefined);
    tokenPipe.end();
  }
  // the server logs to both; kept scrubbed for the hub's log when it ends
  const outputs = [stdout, stderr].flatMap((stream) =>
    stream === null ? [] : [tailOf(stream, redactor)],
  );
  let how: string | null = null;
  const exit = Promise.withResolvers<string>();
  child.once('error', () => {
    how = 'could not be started';
    exit.resolve(how);
  });
  child.once('exit', (code, exitSignal) => {
    how = exitSignal === null ? `exited with ${code}` : `was ended by ${exitSignal}`;
    const output = outputs
      .map((tail) => tail().trim())
      .join('\n')
      .trim()
      .slice(-OUTPUT_LOGGED);
    console.warn(
      `The editor of project ${launch.projectId} ${how}${output === '' ? '' : `:\n${output}`}`,
    );
    exit.resolve(how);
  });
  const ended = exit.promise.then(async (ending) => {
    await onEnd();
    return ending;
  });
  let stopping: Promise<void> | null = null;
  const stop = async (): Promise<void> => {
    stopping ??= (async (): Promise<void> => {
      if (how === null) {
        child.kill('SIGTERM');
        const killer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
        await ended;
        clearTimeout(killer);
      }
      await ended;
    })();
    return stopping;
  };
  return { exited: () => how, ended, stop };
};

// Settles once the server answers over its socket; throws when it exits first, the deadline
// passes, or the launch is stopped (the server stopped first in the last two).
const untilReady = async (launch: EditorLaunch, socket: string, server: Started): Promise<void> => {
  const { signal } = launch;
  const deadline = Date.now() + READY_WITHIN_MS;
  for (;;) {
    const how = server.exited();
    if (how !== null) {
      throw new EditorLaunchFailed(
        `The editor's server ${how} before it was ready; the hub's log has its last output`,
      );
    }
    if (signal.aborted) throw signal.reason;
    if (Date.now() > deadline) {
      throw new EditorLaunchFailed(
        `The editor's server did not answer within ${READY_WITHIN_MS / 1000} seconds`,
      );
    }
    if (await answers(socket, launch.launchId)) return;
    await sleep(READY_POLL_MS, signal);
  }
};

// What the owner is told when a launch fails: a refusal written to be shown as it is (scrubbed of
// the user's values), or a fixed text with the cause in the hub's log, so no path or stack trace
// reaches a client (transport/errors.ts has the same rule).
const failure = (error: unknown, redactor: Redactor | undefined): EditorLaunchFailed => {
  if (error instanceof EditorLaunchFailed) return error;
  if (error instanceof ServicesError || error instanceof SecretsError) {
    const message = redactor === undefined ? error.message : redactor.text(error.message);
    return new EditorLaunchFailed(`The editor did not start: ${message}`);
  }
  console.error('An editor launch failed', error);
  return new EditorLaunchFailed("The editor could not start; the hub's log says why");
};

export const launchEditor = async (launch: EditorLaunch): Promise<RunningEditor> => {
  const taken: Taken = { access: null, scratch: null, egress: null, settings: null, given: false };
  let server: Started | null = null;
  try {
    launch.signal.throwIfAborted();
    const access = await projectAccess(launch);
    taken.access = access;
    const prepared = await prepare(launch, access, taken);
    server = start(launch, prepared, access.redactor, async () => {
      // the settings' last read back, before giveBack removes the scratch they are in
      await taken.settings?.finish();
      giveBack(taken);
    });
    await untilReady(launch, prepared.socket, server);
    taken.settings?.startWatching();
    return { socket: prepared.socket, ended: server.ended, stop: server.stop };
  } catch (error) {
    // nothing of a failed launch runs on: its process is stopped, and what it took given back
    await server?.stop();
    giveBack(taken);
    if (launch.signal.aborted) throw launch.signal.reason;
    throw failure(error, taken.access?.redactor);
  }
};
