/*
 * The seam between server access (the hub running commands on a user's own server over SSH) and
 * whatever carries the connection: a direct SSH connection (directSsh.ts) now, a zero-trust
 * provider's adapter later. Everything the connector needs arrives in a ServerTarget built from the
 * server's database row; there is no environment configuration.
 *
 * Errors are values (Result), never thrown across the seam: the connector turns every failure
 * (a dead process, a refused login, an unusable key) into a TransportError.
 *
 * Contract of a connector:
 *  - Nothing of the connection touches disk or a command line: the private key goes into a
 *    short-lived ssh-agent through stdin, the pinned host key reaches ssh through the environment of
 *    a KnownHostsCommand, `-F /dev/null` keeps ssh from reading any config. The agent and its
 *    socket live in a hub-only folder and are gone when the connection ends (`close`).
 *  - A ControlMaster comes up first, and failures at that step are classified from ssh's message
 *    (unreachable, refused, hostKeyChanged). Once it is up, any exit code, 255 included, is the
 *    remote command's; after a 255 the connector asks the master whether it is still alive and
 *    answers `unreachable` ("connection lost") if it is not.
 *  - `run` caps each of stdout and stderr at `maxBytes` while reading, not after: past it the
 *    process is stopped, `truncated` is true and `exitCode` is -1 (the hub ended it, so there is no
 *    exit code of the command's own). `timeoutMs` bounds the whole call, connecting included.
 *  - `onOutput` hears each piece of stdout and stderr as it is read, in order, up to the same
 *    `maxBytes` of each stream that `run` keeps; the answer still holds the whole of it.
 *  - `detachedJobId` (a UUID the caller made) asks for a run that outlives its connection: the
 *    connector starts the command on the server, answers when it is started (exit code 0; any other
 *    code means nothing was started) with no output of the command's, and the command's result is
 *    read later with ordinary runs of detachedJob.ts's commands. `timeoutMs` then bounds only the
 *    starting, `maxBytes` is what the job keeps of each stream. A connector that cannot do that
 *    answers `refused`, never an attached run in its place.
 */

export type TransportError =
  // the target, its key or the adapter cannot be used as given: a bad field, an unusable key
  | { kind: 'notConfigured'; detail: string }
  // the address policy (card T11) refused the address; passed through, never produced here
  | { kind: 'blockedAddress'; address: string }
  // the server presented a different host key than the pinned one
  | { kind: 'hostKeyChanged'; fingerprint: string }
  // the server answered and said no: authentication failure, ACL deny, a request not carried
  | { kind: 'refused'; detail: string }
  | { kind: 'unreachable'; detail: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  // an adapter wants the person to log in first (adapters only, later)
  | { kind: 'loginRequired'; url: string; expiresAt: Date };

export type Result<T> = { ok: true; value: T } | { ok: false; error: TransportError };

// Everything one connection is made from. `address` is already vetted by the address policy, which
// resolved the host: the connector connects to exactly this address, and checks the server's key
// against the pinned `hostKey` under the name `hostKeyAlias`.
export interface ServerTarget {
  userId: number;
  serverId: number;
  address: string;
  hostKeyAlias: string;
  port: number;
  sshUser: string;
  // the pinned public key: `<type> <base64>`; null until the person has confirmed the server's
  // key, and a connector then answers notConfigured rather than connect to an unverified host
  hostKey: string | null;
  // 'direct', or the name of a ConnectAdapter
  adapter: 'direct' | string;
}

// How a provider puts itself in front of the connection. Both members are hub-defined, never user
// text.
export interface ConnectAdapter {
  readonly name: string;
  // the program (and its arguments) ssh starts to reach the server, or null for a direct connection
  proxyCommand(target: ServerTarget): Array<string> | null;
  ready(
    target: ServerTarget,
  ): Promise<Result<{ kind: 'ready' } | { kind: 'challenge'; url: string; expiresAt: Date }>>;
}

export type ServerCommand = { argv: Array<string> } | { shell: string };

// Text of a command's output as it arrives, one call per piece read, in order within a stream.
export type OutputListener = (stream: 'stdout' | 'stderr', text: string) => void;

export interface RunOptions {
  timeoutMs: number;
  maxBytes: number;
  detachedJobId?: string;
  signal: AbortSignal;
  // called with the command's own output while it runs, at most maxBytes of each stream (what
  // `run` keeps), and never on a detached run, which answers only when started. A listener that
  // throws ends the call as an error, so it must not
  onOutput?: OutputListener;
}

export interface RunOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface ServerConnector {
  run(
    target: ServerTarget,
    command: ServerCommand,
    options: RunOptions,
  ): Promise<Result<RunOutput>>;
  // ends the target's connection: the master, the agent and the folder holding their sockets
  close(target: ServerTarget): Promise<void>;
}

export const succeeded = <T>(value: T): Result<T> => ({ ok: true, value });

export const failed = (error: TransportError): Result<never> => ({ ok: false, error });
