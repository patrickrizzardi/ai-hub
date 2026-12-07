import { stat } from 'node:fs/promises';
import { sshBinary } from './sshBinaries';
import { runSsh } from './sshProcess';
import { succeeded } from './transport';
import type { Result, ServerTarget } from './transport';

/*
 * One file copied from a server by the stock scp client (the SFTP protocol, `-s`), over the target's
 * existing ControlMaster, so it uses the same stored key, pinned host key and connection as a command
 * (directSsh.ts). SFTP needs no remote shell, which is why it works against Windows OpenSSH whose
 * default shell is cmd (no `cat` there). The remote path is sent as given, never parsed by a shell.
 *
 * scp has no size limit, so this one polls the local file while it is written and ends scp once the
 * file passes `maxFileBytes`: O(copy time / poll interval) stats, O(1) memory. A copy that ended
 * that way reports `overCap`, and the partial file is the caller's to remove.
 */

const POLL_INTERVAL_MS = 25;
const SMALL_OUTPUT_BYTES = 4_096;

export interface FetchSpec {
  // an absolute local path whose folder exists
  localPath: string;
  remotePath: string;
  maxFileBytes: number;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface FetchOutput {
  exitCode: number;
  // scp's own message, which names why a copy failed
  stderr: string;
  // the local file's size once scp ended; null when none was made
  bytes: number | null;
  // scp was ended because the file passed maxFileBytes
  overCap: boolean;
}

// `user@host:path`, the host in brackets when it is an IPv6 address.
const remoteOperand = (target: ServerTarget, remotePath: string): string => {
  const host = target.address.includes(':') ? `[${target.address}]` : target.address;
  return `${target.sshUser}@${host}:${remotePath}`;
};

// What scp is started with: the options a session on the master carries (`sessionOptions`, from
// directSsh.ts), the hub's own ssh program for the transport, then the operands.
export const scpArgv = (
  target: ServerTarget,
  sessionOptions: ReadonlyArray<string>,
  spec: Pick<FetchSpec, 'remotePath' | 'localPath'>,
): Array<string> => [
  '-q',
  '-s',
  '-S',
  sshBinary('ssh'),
  '-F',
  '/dev/null',
  '-P',
  String(target.port),
  ...sessionOptions,
  '--',
  remoteOperand(target, spec.remotePath),
  spec.localPath,
];

// The size of the regular file at `path`; null when there is none, or it is not a file (scp makes
// a folder when its operand matches several files).
const sizeOf = async (path: string): Promise<number | null> => {
  try {
    const stats = await stat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
};

// Ends scp (through `capReached`) once the local file passes the cap; stops when `finished` aborts.
const watchSize = async (
  spec: FetchSpec,
  finished: AbortSignal,
  capReached: AbortController,
): Promise<boolean> => {
  while (!finished.aborted) {
    const size = await sizeOf(spec.localPath);
    if (size !== null && size > spec.maxFileBytes) {
      capReached.abort();
      return true;
    }
    await Bun.sleep(POLL_INTERVAL_MS);
  }
  return false;
};

export const runScpFetch = async (
  argv: ReadonlyArray<string>,
  spec: FetchSpec,
): Promise<Result<FetchOutput>> => {
  const capReached = new AbortController();
  const finished = new AbortController();
  const watching = watchSize(spec, finished.signal, capReached);
  const ran = await runSsh({
    argv,
    program: 'scp',
    timeoutMs: spec.timeoutMs,
    maxBytes: SMALL_OUTPUT_BYTES,
    signal: AbortSignal.any([spec.signal, capReached.signal]),
  });
  finished.abort();
  const watcherSawCap = await watching;
  const bytes = await sizeOf(spec.localPath);
  // scp may end just before the watcher saw the file pass the cap
  const overCap = watcherSawCap || (bytes !== null && bytes > spec.maxFileBytes);
  if (!ran.ok) {
    return overCap ? succeeded({ exitCode: -1, stderr: '', bytes, overCap: true }) : ran;
  }
  return succeeded({ exitCode: ran.value.exitCode, stderr: ran.value.stderr, bytes, overCap });
};
