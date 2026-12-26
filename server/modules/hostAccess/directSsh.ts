import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isJobId, launchCommand } from './detachedJob';
import { forwardKey, forwardOperand, forwardSocketPath, forwardSpecProblem } from './portForward';
import type { ForwardedSocket, ForwardSpec } from './portForward';
import { checkTarget } from './serverTarget';
import type { PinnedHostKey } from './serverTarget';
import { runScpFetch, scpArgv } from './scpFetch';
import type { FetchOutput, FetchSpec } from './scpFetch';
import { quoteArgv } from './shellQuote';
import { loadKey, startAgent } from './sshAgent';
import type { SshAgent } from './sshAgent';
import { classifySshEnd } from './sshErrors';
import { runSsh, startSsh } from './sshProcess';
import type { SshChild } from './sshProcess';
import { readCapped } from '../git/git';
import { waitForSocket } from './socketWait';
import { failed, succeeded } from './transport';
import type {
  ConnectAdapter,
  Result,
  RunOptions,
  RunOutput,
  ServerCommand,
  ServerConnector,
  ServerTarget,
} from './transport';
import { defaultWorkFolderPath, openWorkFolder } from './workFolder';
import type { ConnectionFolder, WorkFolder } from './workFolder';

/*
 * The ServerConnector over the stock OpenSSH client (a child process, argv only), one ControlMaster
 * per target. Every ssh runs with `-F /dev/null` and options this file chooses; a user's values
 * (checked by serverTarget.ts) only fill the address, port, user, host key name and pinned key.
 *
 * Where each secret goes, so none is on disk or in an argv:
 *  - the private key: the secrets store -> ssh-add's stdin -> a per-connection ssh-agent
 *    (sshAgent.ts) in the connection's hub-only folder;
 *  - the pinned host key (public): the environment of ssh, read back by a KnownHostsCommand that
 *    prints it as a known_hosts line under the target's HostKeyAlias.
 *
 * Failures while the master comes up are read from ssh's message (sshErrors.ts); once it is up,
 * every exit code is the remote command's, 255 included, and only a master that has died turns a
 * 255 into `unreachable` ("connection lost").
 */

const CONNECT_TIMEOUT_SECONDS = 10;
const SMALL_OUTPUT_BYTES = 4_096;
const CLOSE_TIMEOUT_MS = 2_000;
const PIPE_SETTLE_MS = 100;
const KILL_GRACE_MS = 2_000;
const SSH_FAILURE_EXIT_CODE = 255;
const PINNED_HOST_KEY_VARIABLE = 'HUB_PINNED_HOST_KEY';
// KnownHostsCommand prints the line the environment carries; the key was checked to hold no quote
// or shell character (serverTarget.ts)
const KNOWN_HOSTS_COMMAND = `/bin/sh -c 'echo "$${PINNED_HOST_KEY_VARIABLE}"'`;

export interface DirectSshOptions {
  // the target's private key, from the secrets store
  loadPrivateKey: (target: ServerTarget) => Promise<Result<string>>;
  // providers that may sit in front of the connection; 'direct' needs none
  adapters?: ReadonlyArray<ConnectAdapter>;
  workFolder?: WorkFolder;
}

export interface DirectSshConnector extends ServerConnector {
  // copies one file from the server to a local path over the target's connection (scpFetch.ts);
  // like `run`, the exit code is the copy's own and only a dead connection is an error
  copyFrom(target: ServerTarget, spec: FetchSpec): Promise<Result<FetchOutput>>;
  // makes the server's connection (if there is none) carry one local forward, a unix socket in the
  // connection's hub-only folder to remoteHost:remotePort from the server (portForward.ts), and answers the
  // socket's path; the same forward is answered again until the connection or the forward ends
  forwardPort(target: ServerTarget, spec: ForwardSpec): Promise<Result<ForwardedSocket>>;
  // ends that forward on the server's live connection, if any; the connection stays
  cancelForward(
    userId: number,
    serverId: number,
    remotePort: number,
    remoteHost?: string,
  ): Promise<void>;
  // ends one server's connection, as close does, when only its ids are at hand (its key, host,
  // user or port changed, or it was deleted)
  closeServer(userId: number, serverId: number): Promise<void>;
  // ends every connection (the hub stopping)
  closeAll(): Promise<void>;
}

// How long a call may take and what can end it early. Callers share a connection but not each
// other's limits.
interface CallLimits {
  deadline: number;
  signal: AbortSignal;
}

// A connection being made, with the target it is for and the limits of the call that started it.
// close and closeAll abort `closing`: the opening stops where it is (a master still logging in is
// ended) and ends whatever it has made, so no agent outlives the close that ended its connection.
interface Opening {
  signature: string;
  limits: CallLimits;
  closing: AbortController;
  result: Promise<Result<Connection>>;
}

interface Connection {
  // remote port -> socket path of its live forward (portForward.ts)
  forwards: Map<string, string>;
  target: ServerTarget;
  master: SshChild;
  signature: string;
  folder: ConnectionFolder;
  agent: SshAgent;
  controlPath: string;
}

const hostKeyAlgorithms = (keyType: string): string =>
  keyType === 'ssh-rsa' ? 'rsa-sha2-512,rsa-sha2-256' : keyType;

// The options every connection carries: key from the agent only, no forwarding, no prompt, and the
// host must be the pinned one.
const connectionArgs = (
  target: ServerTarget,
  hostKey: PinnedHostKey,
  agent: SshAgent,
  proxy: Array<string> | null,
): Array<string> => [
  '-F',
  '/dev/null',
  '-T',
  '-p',
  String(target.port),
  '-l',
  target.sshUser,
  ...Object.entries({
    BatchMode: 'yes',
    IdentityAgent: agent.socket,
    // `-F /dev/null` still leaves ssh's default identities (~/.ssh/id_* of the hub's own OS user,
    // found through the password database, not HOME): without this a server that refuses the
    // user's key could be logged in to with the hub operator's own key
    IdentityFile: 'none',
    PreferredAuthentications: 'publickey',
    PasswordAuthentication: 'no',
    KbdInteractiveAuthentication: 'no',
    StrictHostKeyChecking: 'yes',
    HostKeyAlias: target.hostKeyAlias,
    HostKeyAlgorithms: hostKeyAlgorithms(hostKey.type),
    UserKnownHostsFile: '/dev/null',
    GlobalKnownHostsFile: '/dev/null',
    KnownHostsCommand: KNOWN_HOSTS_COMMAND,
    UpdateHostKeys: 'no',
    VerifyHostKeyDNS: 'no',
    ForwardAgent: 'no',
    ForwardX11: 'no',
    ClearAllForwardings: 'yes',
    PermitLocalCommand: 'no',
    LogLevel: 'ERROR',
    ConnectTimeout: String(CONNECT_TIMEOUT_SECONDS),
    ProxyCommand: proxy === null ? 'none' : quoteArgv(proxy),
  }).flatMap(([name, value]) => ['-o', `${name}=${value}`]),
];

// What a command on the master's connection runs with. If the master is gone, ssh would connect
// again by itself; these leave it nothing to do that with (no key, no program to reach the host).
// A session asks the master for forwarding by its own options (the master's agent is the one
// holding the key), so it carries the no-forwarding options too.
const sessionOptions = (controlPath: string, forwarding = false): Array<string> =>
  Object.entries({
    ControlMaster: 'no',
    ControlPath: controlPath,
    BatchMode: 'yes',
    StrictHostKeyChecking: 'yes',
    IdentityAgent: 'none',
    IdentityFile: 'none',
    PubkeyAuthentication: 'no',
    ForwardAgent: 'no',
    ForwardX11: 'no',
    // a mux request for a forward is the one session that must keep its -L (portForward.ts)
    ClearAllForwardings: forwarding ? 'no' : 'yes',
    ProxyCommand: '/bin/false',
    LogLevel: 'ERROR',
  }).flatMap(([name, value]) => ['-o', `${name}=${value}`]);

const sessionArgs = (
  target: ServerTarget,
  controlPath: string,
  forwarding = false,
): Array<string> => [
  '-F',
  '/dev/null',
  '-T',
  '-p',
  String(target.port),
  '-l',
  target.sshUser,
  ...sessionOptions(controlPath, forwarding),
];

const signatureOf = (target: ServerTarget): string =>
  JSON.stringify([
    target.address,
    target.port,
    target.sshUser,
    target.hostKeyAlias,
    target.hostKey,
    target.adapter,
  ]);

// Whether the child has ended, by exit or by a signal (a killed child has no exit code). A master
// that died (killed, or its link lost) is replaced by the next call: it leaves its forward sockets in
// the folder and would otherwise still look like the connection, and a request through them is refused.
const hasExited = (child: SshChild): boolean =>
  child.exitCode !== null || child.signalCode !== null;

// SIGTERM, and SIGKILL if it has not gone KILL_GRACE_MS later; resolves once it has exited.
const stopChild = async (child: SshChild): Promise<void> => {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  const killer = setTimeout(() => {
    child.kill('SIGKILL');
  }, KILL_GRACE_MS);
  await child.exited;
  clearTimeout(killer);
};

// The caller's own limit, when it has been reached.
const limitProblem = (limits: CallLimits): Result<never> | null => {
  if (limits.signal.aborted) return failed({ kind: 'cancelled' });
  if (Date.now() >= limits.deadline) return failed({ kind: 'timeout' });
  return null;
};

// What `pending` answers, or the caller's own timeout or cancel if that comes first: a connection
// being made (the key store, an adapter, another caller's opening) may outlast this caller's
// limits. The caller is answered at its limit; the opening goes on to its own end.
const withinLimits = async <T>(
  pending: Promise<Result<T>>,
  limits: CallLimits,
): Promise<Result<T>> => {
  const reached = limitProblem(limits);
  if (reached !== null) return reached;
  const listeners: { timer?: ReturnType<typeof setTimeout>; onAbort?: () => void } = {};
  const limitHit = new Promise<Result<never>>((resolve) => {
    listeners.timer = setTimeout(() => {
      resolve(failed({ kind: 'timeout' }));
    }, limits.deadline - Date.now());
    listeners.onAbort = (): void => {
      resolve(failed({ kind: 'cancelled' }));
    };
    limits.signal.addEventListener('abort', listeners.onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, limitHit]);
  } finally {
    clearTimeout(listeners.timer);
    if (listeners.onAbort !== undefined) {
      limits.signal.removeEventListener('abort', listeners.onAbort);
    }
  }
};

// Resolves when `pending` settles or `limitMs` has passed, whichever is first.
const settledWithin = async (pending: Promise<unknown>, limitMs: number): Promise<void> => {
  const timer: { handle?: ReturnType<typeof setTimeout> } = {};
  try {
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer.handle = setTimeout(resolve, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer.handle);
  }
};

// Removes a connection's folder; an error is logged, not thrown. By then its processes are ended, so
// what is left is sockets and no key, and the next start's orphan sweep (sweepOrphans.ts) empties
// it. A throw here would reach run and close, which never throw.
const removeFolder = (folder: ConnectionFolder): void => {
  try {
    folder.remove();
  } catch (error) {
    console.error('Removing a server-access connection folder failed', error);
  }
};

const connectionKey = (target: ServerTarget): string => `${target.userId}:${target.serverId}`;

const refused = (detail: string): Result<never> => failed({ kind: 'refused', detail });

// The command line to send, or why the request is refused before anything connects.
const requestProblem = (command: ServerCommand, options: RunOptions): Result<string> => {
  if (options.signal.aborted) return failed({ kind: 'cancelled' });
  if (options.detachedJobId !== undefined && !isJobId(options.detachedJobId)) {
    return refused('a detached job id must be a lowercase UUID');
  }
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) {
    return refused('timeoutMs must be a positive whole number');
  }
  if (!Number.isInteger(options.maxBytes) || options.maxBytes <= 0) {
    return refused('maxBytes must be a positive whole number');
  }
  const commandLine = 'argv' in command ? quoteArgv(command.argv) : command.shell;
  if (('argv' in command && command.argv.length === 0) || commandLine.trim() === '') {
    return refused('a command is needed; an empty one would open a shell');
  }
  // a detached run is the launcher: it returns once the job is started on its own (detachedJob.ts)
  return succeeded(
    options.detachedJobId === undefined
      ? commandLine
      : launchCommand(options.detachedJobId, commandLine, options.maxBytes),
  );
};

// Brings the target's ControlMaster up as the hub's own child process; ready when its control
// socket exists, which ssh makes once it is logged in. A failure before that is read from ssh's
// message; this is the only step that is.
const startMaster = async (
  plan: {
    target: ServerTarget;
    hostKey: PinnedHostKey;
    proxy: Array<string> | null;
    agent: SshAgent;
    controlPath: string;
  },
  limits: CallLimits,
): Promise<Result<SshChild>> => {
  const { target, hostKey, controlPath } = plan;
  const started = startSsh(
    [
      ...connectionArgs(target, hostKey, plan.agent, plan.proxy),
      '-M',
      '-N',
      '-o',
      `ControlPath=${controlPath}`,
      '--',
      target.address,
    ],
    { [PINNED_HOST_KEY_VARIABLE]: `${target.hostKeyAlias} ${hostKey.type} ${hostKey.base64}` },
  );
  if (!started.ok) return started;
  const master = started.value;
  const stderr = readCapped(master.stderr, SMALL_OUTPUT_BYTES, {
    settled: master.exited.then(async () => Bun.sleep(PIPE_SETTLE_MS)),
  });
  const aborted = new Promise<void>((resolve) => {
    // an abort that came while the agent was being made has fired already
    if (limits.signal.aborted) resolve();
    limits.signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
  const up = await waitForSocket(
    controlPath,
    Promise.race([master.exited, aborted]),
    limits.deadline - Date.now(),
  );
  if (up) return succeeded(master);
  const exited = master.exitCode !== null;
  await stopChild(master);
  if (limits.signal.aborted) return failed({ kind: 'cancelled' });
  if (!exited) return failed({ kind: 'timeout' });
  const message = (await stderr).bytes.toString('utf8');
  return failed(
    classifySshEnd(SSH_FAILURE_EXIT_CODE, message) ?? {
      kind: 'unreachable',
      detail: message.trim().slice(0, 300),
    },
  );
};

// After a 255: is the master still there? If not, the 255 was the connection's, not the command's.
const isMasterAlive = async (target: ServerTarget, connection: Connection): Promise<boolean> => {
  const checked = await runSsh({
    argv: [...sessionArgs(target, connection.controlPath), '-O', 'check', '--', target.address],
    timeoutMs: CLOSE_TIMEOUT_MS,
    maxBytes: SMALL_OUTPUT_BYTES,
    signal: new AbortController().signal,
  });
  return checked.ok && checked.value.exitCode === 0;
};

// Ends the connection: the master (waited for, so its socket is released), the agent, the folder.
const dispose = async (connection: Connection): Promise<void> => {
  await stopChild(connection.master);
  await connection.agent.stop();
  removeFolder(connection.folder);
};

export const createDirectSsh = ({
  loadPrivateKey,
  adapters = [],
  workFolder = openWorkFolder(defaultWorkFolderPath()),
}: DirectSshOptions): DirectSshConnector => {
  const connections = new Map<string, Connection>();
  // one connection is opened once, however many runs ask for it at the same time
  const connecting = new Map<string, Opening>();

  // The adapter's proxy command for the target, or why the adapter cannot be used.
  const proxyFor = async (target: ServerTarget): Promise<Result<Array<string> | null>> => {
    if (target.adapter === 'direct') return succeeded(null);
    const adapter = adapters.find((candidate) => candidate.name === target.adapter);
    if (adapter === undefined) {
      return failed({
        kind: 'notConfigured',
        detail: `no connect adapter named ${target.adapter}`,
      });
    }
    const ready = await adapter.ready(target);
    if (!ready.ok) return ready;
    if (ready.value.kind === 'challenge') {
      return failed({
        kind: 'loginRequired',
        url: ready.value.url,
        expiresAt: ready.value.expiresAt,
      });
    }
    return succeeded(adapter.proxyCommand(target));
  };

  // What can throw while a connection is made (the key store, an adapter, making the folder) comes
  // back as a value: a connector never throws past its seam. The error's code is named, not its
  // message, which may hold a path the hub keeps private.
  const open = async (
    target: ServerTarget,
    hostKey: PinnedHostKey,
    limits: CallLimits,
  ): Promise<Result<Connection>> => {
    try {
      return await openConnection(target, hostKey, limits);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      return failed({
        kind: 'notConfigured',
        detail: `the connection could not be set up${code === undefined ? '' : ` (${code})`}`,
      });
    }
  };

  // Starts the agent, loads the key and brings the master up; everything it made is removed on a
  // failure.
  const openConnection = async (
    target: ServerTarget,
    hostKey: PinnedHostKey,
    limits: CallLimits,
  ): Promise<Result<Connection>> => {
    const proxy = await proxyFor(target);
    if (!proxy.ok) return proxy;
    const privateKey = await loadPrivateKey(target);
    if (!privateKey.ok) return privateKey;
    // the key store or the adapter may have taken the caller's whole time: start nothing for it
    const limitReached = limitProblem(limits);
    if (limitReached !== null) return limitReached;
    const folder = workFolder.connectionFolder();
    const agent = await startAgent(folder.path);
    if (!agent.ok) {
      removeFolder(folder);
      return agent;
    }
    const abandon = async (): Promise<void> => {
      await agent.value.stop();
      removeFolder(folder);
    };
    const loaded = await loadKey(agent.value, privateKey.value);
    if (!loaded.ok) {
      await abandon();
      return loaded;
    }
    // a limit or a close reached while the key was loading: start no master for it
    const limitReachedLoading = limitProblem(limits);
    if (limitReachedLoading !== null) {
      await abandon();
      return limitReachedLoading;
    }
    const controlPath = join(folder.path, 'cm');
    const master = await startMaster(
      { target, hostKey, proxy: proxy.value, agent: agent.value, controlPath },
      limits,
    );
    if (!master.ok) {
      await abandon();
      return master;
    }
    return succeeded({
      forwards: new Map(),
      target,
      signature: signatureOf(target),
      master: master.value,
      folder,
      agent: agent.value,
      controlPath,
    });
  };

  // Opens the target's connection as the one every caller of it shares, and keeps it once made.
  const startOpening = async (
    target: ServerTarget,
    hostKey: PinnedHostKey,
    limits: CallLimits,
  ): Promise<Result<Connection>> => {
    const key = connectionKey(target);
    const closing = new AbortController();
    // the opening ends at the caller's limits or at a close, whichever comes first
    const openingLimits = {
      deadline: limits.deadline,
      signal: AbortSignal.any([limits.signal, closing.signal]),
    };
    const result = open(target, hostKey, openingLimits)
      .then(async (opened): Promise<Result<Connection>> => {
        if (!opened.ok) return opened;
        // close or closeAll ran as it was made: nothing would end a connection kept after it
        if (closing.signal.aborted) {
          await dispose(opened.value);
          return failed({ kind: 'cancelled' });
        }
        connections.set(key, opened.value);
        return opened;
      })
      .finally(() => {
        connecting.delete(key);
      });
    connecting.set(key, { signature: signatureOf(target), limits, closing, result });
    return result;
  };

  // The target's live connection, made if there is none. Callers share one opening but each keeps
  // its own limits: an opening that ended on another caller's timeout or abort is not this
  // caller's answer, so it looks again while its own limits allow.
  const connectionFor = async (
    target: ServerTarget,
    limits: CallLimits,
  ): Promise<Result<Connection>> => {
    const key = connectionKey(target);
    const signature = signatureOf(target);
    for (;;) {
      const reached = limitProblem(limits);
      if (reached !== null) return reached;
      const opening = connecting.get(key);
      if (opening !== undefined) {
        const joined = await withinLimits(opening.result, limits);
        // close or closeAll ended it: that is the answer of this caller too, not another's limit
        if (!joined.ok && joined.error.kind === 'cancelled' && opening.closing.signal.aborted) {
          return joined;
        }
        const endedByOthersLimit =
          opening.limits !== limits &&
          !joined.ok &&
          (joined.error.kind === 'timeout' || joined.error.kind === 'cancelled');
        if (opening.signature === signature && !endedByOthersLimit) return joined;
        continue;
      }
      const existing = connections.get(key);
      if (existing?.signature === signature && !hasExited(existing.master)) {
        return succeeded(existing);
      }
      if (existing !== undefined) {
        await closeConnection(key);
        continue;
      }
      const hostKey = checkTarget(target);
      if (!hostKey.ok) return hostKey;
      return withinLimits(startOpening(target, hostKey.value, limits), limits);
    }
  };

  // Ends the target's connection; one still being made is aborted (it ends what it has made) and
  // waited for CLOSE_TIMEOUT_MS at most, so a stuck key store or adapter cannot hang the caller.
  // With `only`, ends that connection if it is still the target's: a run that found its own
  // connection dead must not end the newer one another run has made since.
  const closeConnection = async (key: string, only?: Connection): Promise<void> => {
    const opening = connecting.get(key);
    if (only === undefined && opening !== undefined) {
      opening.closing.abort();
      await settledWithin(opening.result, CLOSE_TIMEOUT_MS);
    }
    const connection = connections.get(key);
    if (connection === undefined || (only !== undefined && connection !== only)) return;
    connections.delete(key);
    await dispose(connection);
  };

  const run = async (
    target: ServerTarget,
    command: ServerCommand,
    options: RunOptions,
  ): Promise<Result<RunOutput>> => {
    const commandLine = requestProblem(command, options);
    if (!commandLine.ok) return commandLine;
    const deadline = Date.now() + options.timeoutMs;
    const connection = await connectionFor(target, { deadline, signal: options.signal });
    if (!connection.ok) return connection;
    const ran = await runSsh({
      argv: [
        ...sessionArgs(target, connection.value.controlPath),
        '--',
        target.address,
        commandLine.value,
      ],
      timeoutMs: Math.max(1, deadline - Date.now()),
      maxBytes: options.maxBytes,
      signal: options.signal,
      // a detached run's output is the launcher's, not the command's
      ...(options.detachedJobId === undefined && options.onOutput !== undefined
        ? { onOutput: options.onOutput }
        : {}),
    });
    if (!ran.ok || ran.value.exitCode !== SSH_FAILURE_EXIT_CODE) return ran;
    if (await isMasterAlive(target, connection.value)) return ran;
    await closeConnection(connectionKey(target), connection.value);
    return failed({ kind: 'unreachable', detail: 'connection lost' });
  };

  const copyFrom = async (target: ServerTarget, spec: FetchSpec): Promise<Result<FetchOutput>> => {
    if (spec.signal.aborted) return failed({ kind: 'cancelled' });
    if (!Number.isInteger(spec.timeoutMs) || spec.timeoutMs <= 0) {
      return refused('timeoutMs must be a positive whole number');
    }
    const deadline = Date.now() + spec.timeoutMs;
    const connection = await connectionFor(target, { deadline, signal: spec.signal });
    if (!connection.ok) return connection;
    const copied = await runScpFetch(
      scpArgv(target, sessionOptions(connection.value.controlPath), spec),
      { ...spec, timeoutMs: Math.max(1, deadline - Date.now()) },
    );
    if (!copied.ok || copied.value.exitCode !== SSH_FAILURE_EXIT_CODE) return copied;
    if (await isMasterAlive(target, connection.value)) return copied;
    await closeConnection(connectionKey(target), connection.value);
    return failed({ kind: 'unreachable', detail: 'connection lost' });
  };

  // A forward whose socket is gone (its master was replaced) is made again; see portForward.ts.
  const forwardPort = async (
    target: ServerTarget,
    spec: ForwardSpec,
  ): Promise<Result<ForwardedSocket>> => {
    if (spec.signal.aborted) return failed({ kind: 'cancelled' });
    const problem = forwardSpecProblem(spec);
    if (problem !== null) return refused(problem);
    const key = forwardKey(spec.remotePort, spec.remoteHost);
    const limits = { deadline: Date.now() + spec.timeoutMs, signal: spec.signal };
    const connection = await connectionFor(target, limits);
    if (!connection.ok) return connection;
    const live = connection.value;
    const known = live.forwards.get(key);
    if (known !== undefined && existsSync(known)) return succeeded({ socketPath: known });
    const socketPath = forwardSocketPath(live.folder.path, spec.remotePort, spec.remoteHost);
    if (socketPath === null) return refused('the forward socket path is too long');
    const asked = await runSsh({
      argv: [
        ...sessionArgs(target, live.controlPath, true),
        '-O',
        'forward',
        '-L',
        forwardOperand(socketPath, spec.remotePort, spec.remoteHost),
        '--',
        target.address,
      ],
      timeoutMs: Math.max(1, limits.deadline - Date.now()),
      maxBytes: SMALL_OUTPUT_BYTES,
      signal: spec.signal,
    });
    if (!asked.ok) return asked;
    if (asked.value.exitCode === 0) {
      live.forwards.set(key, socketPath);
      return succeeded({ socketPath });
    }
    // a master that has died is the connection's failure; one that is up refused this forward
    if (!(await isMasterAlive(target, live))) {
      await closeConnection(connectionKey(target), live);
      return failed({ kind: 'unreachable', detail: 'connection lost' });
    }
    return refused(`the server refused the forward: ${asked.value.stderr.trim().slice(0, 200)}`);
  };

  const cancelForward = async (
    userId: number,
    serverId: number,
    remotePort: number,
    remoteHost?: string,
  ): Promise<void> => {
    const live = connections.get(`${userId}:${serverId}`);
    const key = forwardKey(remotePort, remoteHost);
    const socketPath = live?.forwards.get(key);
    if (live === undefined || socketPath === undefined) return;
    live.forwards.delete(key);
    await runSsh({
      argv: [
        ...sessionArgs(live.target, live.controlPath, true),
        '-O',
        'cancel',
        '-L',
        forwardOperand(socketPath, remotePort, remoteHost),
        '--',
        live.target.address,
      ],
      timeoutMs: CLOSE_TIMEOUT_MS,
      maxBytes: SMALL_OUTPUT_BYTES,
      signal: new AbortController().signal,
    });
  };

  return {
    run,
    copyFrom,
    forwardPort,
    cancelForward,
    close: async (target) => closeConnection(connectionKey(target)),
    closeServer: async (userId, serverId) => closeConnection(`${userId}:${serverId}`),
    closeAll: async () => {
      const live = [...connections.values()];
      connections.clear();
      const openings = [...connecting.values()];
      for (const opening of openings) opening.closing.abort();
      await Promise.all([
        settledWithin(
          Promise.all(openings.map(async (opening) => opening.result)),
          CLOSE_TIMEOUT_MS,
        ),
        ...live.map(async (connection) => dispose(connection)),
      ]);
    },
  };
};
