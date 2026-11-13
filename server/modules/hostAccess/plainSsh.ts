import { rmSync } from 'node:fs';
import { checkKeyFile, readHostSshSettings } from './config';
import type { PlainSshSettings } from './config';
import { quoteArgv } from './shellQuote';
import { runSsh } from './sshProcess';
import { failed, succeeded } from './transport';
import type {
  AdminLoginStart,
  HostCommand,
  HostLevel,
  HostTransport,
  Result,
  RunOptions,
  RunOutput,
} from './transport';
import { defaultWorkFolderPath, openWorkFolder } from './workFolder';
import type { WorkFolder } from './workFolder';

/*
 * The plain-SSH HostTransport: the stock OpenSSH client as a child process (argv only), one
 * ControlMaster per admin key, `StrictHostKeyChecking yes` against the one pinned host key, and
 * the two private keys read in place from the files config.ts names. A zero-trust provider's
 * adapter is this same shape with a ProxyCommand in front; none is assumed here.
 *
 * Plain SSH needs no login for the admin level (adminNeedsLogin false), and its passes never end.
 * `simulation` makes it behave like a provider that does, so everything above the seam can be
 * proven before one is chosen: a login challenge the caller completes by hand (completeChallenge),
 * and passes that end at a given time. It is a test hook, not configuration.
 */

const CONNECT_TIMEOUT_SECONDS = 10;
const CLOSE_TIMEOUT_MS = 5_000;
const CLOSE_MAX_BYTES = 4_096;
const KNOWN_HOSTS_FILE = 'known_hosts';

export interface Simulation {
  // admin access starts with a login: beginAdminLogin answers with this challenge until it is
  // completed with completeChallenge or ends at its expiresAt
  challenge?: { url: string; expiresAt: Date };
  // when the admin pass a completed login grants ends; null (or left out) means never
  adminPassExpiresAt?: Date | null;
  // when the observe pass ends; null (or left out) means never
  observePassExpiresAt?: Date | null;
}

export interface PlainSshOptions {
  // read on every call; the default reads the process environment (config.ts)
  readSettings?: () => Result<PlainSshSettings>;
  workFolder?: WorkFolder;
  now?: () => Date;
  simulation?: Simulation;
}

export interface PlainSshTransport extends HostTransport {
  // test hook: the person behind the simulated challenge logged in
  completeChallenge(key: string): void;
  // closes every admin connection; the work folder is left for whoever opened it
  close(): Promise<void>;
  // closes the admin connections a hub that died left running in the work folder
  closeStaleConnections(): Promise<void>;
}

type AdminSession =
  | {
      state: 'pending';
      challenge: { url: string; expiresAt: Date };
      // set when the simulated person has logged in; waiters are the awaitAdminLogin calls to wake
      completed: boolean;
      waiters: Set<() => void>;
    }
  | { state: 'active'; passExpiresAt: Date | null };

const refused = (detail: string): Result<never> => failed({ kind: 'refused', detail });

const knownHostsLine = (settings: PlainSshSettings): string => {
  // ssh looks a host on port 22 up by its bare name and any other port as [name]:port
  const pattern = settings.port === 22 ? settings.host : `[${settings.host}]:${settings.port}`;
  return `${pattern} ${settings.hostKey.type} ${settings.hostKey.base64}\n`;
};

// The options every connection carries: key only, no agent, no forwarding, no prompt, no config
// file, and the host must be the pinned one.
const connectionArgs = (
  settings: PlainSshSettings,
  level: HostLevel,
  keyFile: string,
  knownHostsFile: string,
): Array<string> => [
  '-F',
  'none',
  '-T',
  '-i',
  keyFile,
  '-p',
  String(settings.port),
  '-l',
  settings.users[level],
  ...Object.entries({
    BatchMode: 'yes',
    IdentitiesOnly: 'yes',
    IdentityAgent: 'none',
    PreferredAuthentications: 'publickey',
    PasswordAuthentication: 'no',
    KbdInteractiveAuthentication: 'no',
    StrictHostKeyChecking: 'yes',
    UserKnownHostsFile: knownHostsFile,
    GlobalKnownHostsFile: '/dev/null',
    UpdateHostKeys: 'no',
    VerifyHostKeyDNS: 'no',
    ForwardAgent: 'no',
    ForwardX11: 'no',
    ClearAllForwardings: 'yes',
    PermitLocalCommand: 'no',
    LogLevel: 'ERROR',
    ConnectTimeout: String(CONNECT_TIMEOUT_SECONDS),
  }).flatMap(([name, value]) => ['-o', `${name}=${value}`]),
];

const isExpired = (expiresAt: Date | null, now: Date): boolean =>
  expiresAt !== null && expiresAt.getTime() <= now.getTime();

// The command line to send, or why the request is refused before anything connects.
const requestProblem = (
  level: HostLevel,
  key: string | null,
  cmd: HostCommand,
  opts: RunOptions,
): Result<string> => {
  if (opts.signal.aborted) return failed({ kind: 'cancelled' });
  if (opts.detachedJobId !== undefined) return refused('detached runs are not built yet');
  if (!Number.isInteger(opts.timeoutMs) || opts.timeoutMs <= 0) {
    return refused('timeoutMs must be a positive whole number');
  }
  if (!Number.isInteger(opts.maxBytes) || opts.maxBytes <= 0) {
    return refused('maxBytes must be a positive whole number');
  }
  if ((level === 'admin') === (key === null)) {
    return refused(level === 'admin' ? 'admin needs its login key' : 'observe takes no key');
  }
  const command = 'argv' in cmd ? quoteArgv(cmd.argv) : cmd.shell;
  if (('argv' in cmd && cmd.argv.length === 0) || command.trim() === '') {
    return refused('a command is needed; an empty one would open a shell');
  }
  return succeeded(command);
};

export const createPlainSsh = ({
  readSettings = () => readHostSshSettings(Bun.env),
  workFolder = openWorkFolder(defaultWorkFolderPath()),
  now = () => new Date(),
  simulation = {},
}: PlainSshOptions = {}): PlainSshTransport => {
  const sessions = new Map<string, AdminSession>();

  // The settings, the checked key file of the level and the pinned known_hosts file, or why not.
  const connectionFor = async (
    level: HostLevel,
  ): Promise<Result<{ settings: PlainSshSettings; keyFile: string; knownHosts: string }>> => {
    const settings = readSettings();
    if (!settings.ok) return settings;
    const keyFile = await checkKeyFile(level, settings.value.keyFiles[level]);
    if (!keyFile.ok) return keyFile;
    try {
      const knownHosts = workFolder.write(KNOWN_HOSTS_FILE, knownHostsLine(settings.value));
      return succeeded({ settings: settings.value, keyFile: keyFile.value, knownHosts });
    } catch (error) {
      return failed({ kind: 'notConfigured', detail: `host access folder: ${String(error)}` });
    }
  };

  const ssh = async (
    level: HostLevel,
    extra: ReadonlyArray<string>,
    command: string | null,
    { timeoutMs, maxBytes, signal }: Pick<RunOptions, 'timeoutMs' | 'maxBytes' | 'signal'>,
  ): Promise<Result<RunOutput>> => {
    const connection = await connectionFor(level);
    if (!connection.ok) return connection;
    const { settings, keyFile, knownHosts } = connection.value;
    return runSsh({
      argv: [
        ...connectionArgs(settings, level, keyFile, knownHosts),
        ...extra,
        '--',
        settings.host,
        ...(command === null ? [] : [command]),
      ],
      timeoutMs,
      maxBytes,
      signal,
      privatePaths: [workFolder.path, keyFile],
    });
  };

  // Opens the key's ControlMaster in the background (-f returns once it is authenticated).
  const openMaster = async (key: string, signal: AbortSignal): Promise<Result<void>> => {
    const opened = await ssh(
      'admin',
      ['-M', '-N', '-f', '-o', `ControlPath=${workFolder.controlPath(key)}`],
      null,
      { timeoutMs: CONNECT_TIMEOUT_SECONDS * 1000, maxBytes: CLOSE_MAX_BYTES, signal },
    );
    return opened.ok ? succeeded(undefined) : opened;
  };

  const closeMaster = async (controlPath: string): Promise<Result<void>> => {
    const closed = await ssh('admin', ['-O', 'exit', '-o', `ControlPath=${controlPath}`], null, {
      timeoutMs: CLOSE_TIMEOUT_MS,
      maxBytes: CLOSE_MAX_BYTES,
      signal: new AbortController().signal,
    });
    rmSync(controlPath, { force: true });
    return closed.ok ? succeeded(undefined) : closed;
  };

  // one admin connection is opened once, however many runs ask for it at the same time
  const granting = new Map<string, Promise<Result<{ passExpiresAt: Date | null }>>>();

  const grant = async (
    key: string,
    signal: AbortSignal,
  ): Promise<Result<{ passExpiresAt: Date | null }>> => {
    const inFlight = granting.get(key);
    if (inFlight !== undefined) return inFlight;
    const opening = (async (): Promise<Result<{ passExpiresAt: Date | null }>> => {
      const opened = await openMaster(key, signal);
      if (!opened.ok) return opened;
      const passExpiresAt = simulation.adminPassExpiresAt ?? null;
      sessions.set(key, { state: 'active', passExpiresAt });
      return succeeded({ passExpiresAt });
    })().finally(() => {
      granting.delete(key);
    });
    granting.set(key, opening);
    return opening;
  };

  const newChallenge = (challenge: { url: string; expiresAt: Date }): AdminSession => ({
    state: 'pending',
    challenge,
    completed: false,
    waiters: new Set(),
  });

  const endSession = async (key: string): Promise<Result<void>> => {
    sessions.delete(key);
    return closeMaster(workFolder.controlPath(key));
  };

  const beginAdminLogin = async (key: string): Promise<Result<AdminLoginStart>> => {
    const existing = sessions.get(key);
    if (existing?.state === 'active' && !isExpired(existing.passExpiresAt, now())) {
      return succeeded({ kind: 'ready' });
    }
    if (existing?.state === 'pending') {
      return succeeded({ kind: 'challenge', ...existing.challenge });
    }
    if (existing?.state === 'active') await endSession(key);
    if (simulation.challenge !== undefined) {
      sessions.set(key, newChallenge(simulation.challenge));
      return succeeded({ kind: 'challenge', ...simulation.challenge });
    }
    const granted = await grant(key, new AbortController().signal);
    return granted.ok ? succeeded({ kind: 'ready' }) : granted;
  };

  const awaitAdminLogin = async (
    key: string,
    signal: AbortSignal,
  ): Promise<Result<{ passExpiresAt: Date | null }>> => {
    const session = sessions.get(key);
    if (session === undefined) return refused('admin login was not begun for this key');
    if (session.state === 'active') return succeeded({ passExpiresAt: session.passExpiresAt });
    if (signal.aborted) return failed({ kind: 'cancelled' });
    if (session.completed) return grant(key, signal);
    const outcome = await new Promise<'completed' | 'cancelled' | 'expired'>((resolve) => {
      const settle = (result: 'completed' | 'cancelled' | 'expired'): void => {
        clearTimeout(expiryTimer);
        signal.removeEventListener('abort', onAbort);
        session.waiters.delete(onComplete);
        resolve(result);
      };
      const expiryTimer = setTimeout(
        () => {
          settle('expired');
        },
        Math.max(0, session.challenge.expiresAt.getTime() - now().getTime()),
      );
      const onAbort = (): void => {
        settle('cancelled');
      };
      const onComplete = (): void => {
        settle('completed');
      };
      signal.addEventListener('abort', onAbort, { once: true });
      session.waiters.add(onComplete);
    });
    if (outcome === 'cancelled') return failed({ kind: 'cancelled' });
    if (outcome === 'expired') {
      sessions.delete(key);
      return failed({ kind: 'timeout' });
    }
    return grant(key, signal);
  };

  const runAdmin = async (
    key: string,
    command: string,
    limits: Pick<RunOptions, 'timeoutMs' | 'maxBytes' | 'signal'>,
  ): Promise<Result<RunOutput>> => {
    const session = sessions.get(key);
    if (session?.state === 'pending') {
      return failed({ kind: 'loginRequired', ...session.challenge });
    }
    if (session === undefined && simulation.challenge !== undefined) {
      return failed({ kind: 'loginRequired', ...simulation.challenge });
    }
    if (session === undefined) {
      const granted = await grant(key, limits.signal);
      if (!granted.ok) return granted;
    } else if (isExpired(session.passExpiresAt, now())) {
      await endSession(key);
      return failed({ kind: 'passExpired', level: 'admin' });
    }
    return ssh(
      'admin',
      ['-o', 'ControlMaster=no', '-o', `ControlPath=${workFolder.controlPath(key)}`],
      command,
      limits,
    );
  };

  const run = async (
    level: HostLevel,
    key: string | null,
    cmd: HostCommand,
    opts: RunOptions,
  ): Promise<Result<RunOutput>> => {
    const command = requestProblem(level, key, cmd, opts);
    if (!command.ok) return command;
    const limits = { timeoutMs: opts.timeoutMs, maxBytes: opts.maxBytes, signal: opts.signal };
    if (key !== null) return runAdmin(key, command.value, limits);
    if (isExpired(simulation.observePassExpiresAt ?? null, now())) {
      return failed({ kind: 'passExpired', level: 'observe' });
    }
    return ssh('observe', [], command.value, limits);
  };

  const close = async (): Promise<void> => {
    await Promise.all([...sessions.keys()].map(async (key) => endSession(key)));
  };

  return {
    name: 'plainSsh',
    adminNeedsLogin: simulation.challenge !== undefined,
    observeState: async () => {
      const connection = await connectionFor('observe');
      if (!connection.ok) return connection;
      return succeeded({ expiresAt: simulation.observePassExpiresAt ?? null });
    },
    beginAdminLogin,
    awaitAdminLogin,
    run,
    endAdmin: async (key) => (sessions.has(key) ? endSession(key) : succeeded(undefined)),
    completeChallenge: (key) => {
      const session = sessions.get(key);
      if (session?.state !== 'pending') return;
      session.completed = true;
      for (const wake of session.waiters) wake();
    },
    close,
    closeStaleConnections: async () => {
      await Promise.all(workFolder.controlPaths().map(async (path) => closeMaster(path)));
    },
  };
};
