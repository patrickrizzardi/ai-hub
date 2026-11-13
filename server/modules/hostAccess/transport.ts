/*
 * The seam between host access (agents reaching the hub's host over SSH, at an observe or an admin
 * level) and whatever carries the connection: plain SSH (plainSsh.ts) now, a zero-trust provider
 * later. Nothing above the seam knows which one is behind it, and nothing below it may assume a
 * provider is chosen.
 *
 * Errors are values (Result), never thrown across the seam: every adapter turns its own failures
 * (a dead process, a refused login, a bad key file) into a TransportError.
 *
 * Contract of an adapter:
 *  - `run` checks the pass's expiry before every connect and answers `passExpired` without
 *    connecting: neither provider reliably cuts an open session when its pass ends, so the hub
 *    enforces the end itself.
 *  - `run` caps each of stdout and stderr at `maxBytes` while reading, not after: past it the
 *    process is stopped, `truncated` is true and `exitCode` is -1 (the hub ended it, so there is no
 *    exit code of the command's own).
 *  - An admin `run` needs `beginAdminLogin` (and, after a `challenge`, `awaitAdminLogin`) to have
 *    finished for its key; an adapter whose `adminNeedsLogin` is false opens the admin connection by
 *    itself on the first admin `run`. One admin key is one admin connection, closed by `endAdmin`.
 *  - `detachedJobId` asks for a run that outlives its connection; an adapter that cannot do that
 *    answers `refused`, never an attached run in its place.
 */

export type HostLevel = 'observe' | 'admin';

export type TransportError =
  | { kind: 'loginRequired'; url: string; expiresAt: Date }
  | { kind: 'passExpired'; level: HostLevel }
  // unset or invalid deployment config: HOST_TRANSPORT unset, a missing variable, a missing key file
  | { kind: 'notConfigured'; detail: string }
  // ACL deny, authentication failure, host key mismatch, a key file with loose permissions, or a
  // request the adapter will not carry
  | { kind: 'refused'; detail: string }
  | { kind: 'unreachable'; detail: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' };

export type Result<T> = { ok: true; value: T } | { ok: false; error: TransportError };

export type HostCommand = { argv: Array<string> } | { shell: string };

export interface RunOptions {
  timeoutMs: number;
  maxBytes: number;
  detachedJobId?: string;
  signal: AbortSignal;
}

export interface RunOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export type AdminLoginStart =
  { kind: 'ready' } | { kind: 'challenge'; url: string; expiresAt: Date };

export interface HostTransport {
  readonly name: 'plainSsh' | 'tailscale' | 'cloudflare';
  readonly adminNeedsLogin: boolean;
  observeState(): Promise<Result<{ expiresAt: Date | null }>>;
  beginAdminLogin(key: string): Promise<Result<AdminLoginStart>>;
  awaitAdminLogin(
    key: string,
    signal: AbortSignal,
  ): Promise<Result<{ passExpiresAt: Date | null }>>;
  run(
    level: HostLevel,
    key: string | null,
    cmd: HostCommand,
    opts: RunOptions,
  ): Promise<Result<RunOutput>>;
  endAdmin(key: string): Promise<Result<void>>;
}

export const succeeded = <T>(value: T): Result<T> => ({ ok: true, value });

export const failed = (error: TransportError): Result<never> => ({ ok: false, error });
