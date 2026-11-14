import Server from '../../database/models/Server';
import {
  capUtf8Bytes,
  failCommand,
  finishCommand,
  pendingDetachedCommands,
} from '../hostAccess/audit';
import type { PendingDetachedCommand } from '../hostAccess/audit';
import {
  isJobStarting,
  parseJobState,
  readStreamCommand,
  removeJobCommand,
  statusCommand,
} from '../hostAccess/detachedJob';
import { vetServerAddress } from '../hostAccess/serverAddress';
import { serverConnector } from '../hostAccess/serverConnector';
import { markHostKeyChanged } from '../hostAccess/serverHostKey';
import { ServersError } from '../hostAccess/serversErrors';
import { usableTarget } from '../hostAccess/servers';
import { SSH_STREAM_MAX_BYTES } from '../hostAccess/sshLimits';
import type { RunOutput, ServerTarget } from '../hostAccess/transport';
import { loadRedactor } from '../secrets/userRedactor';
import { sendHubMessage } from './dispatch';
import { sshJobEndMessage } from './hubMessage';
import type { SshJobEnd } from './hubMessage';
import { combined, transportText } from './hubSsh';

/*
 * The collection of detached ssh jobs (card #427; hubSsh.ts starts them, hostAccess/detachedJob.ts
 * says what is on the server). The hub holds nothing of a job but its log row, status detachedPending
 * (hostAccess/audit.ts), so a restart loses nothing: at start and then every COLLECT_INTERVAL_MS the
 * hub asks each pending job's server, with the user's stored key, what became of it:
 *  - running: nothing to do;
 *  - done: its exit code and its two streams (capped as an attached run's) close the row, the
 *    session that started the job is sent the result as a hub message, and the job's folder on the
 *    server is removed;
 *  - missing (no folder: the start never happened, or the folder was removed) or lost (the runner
 *    died with no result: the server restarted, or the job was killed): the row is closed as
 *    failed and the session is told there is no result.
 * It does not look at whether the agent's SSH access is live: the job was started while it was, and
 * its result is the user's own server's, kept for the session that asked. It does respect the user's
 * SSH switch, the address policy and the host key (connectableServer), as every connection does: a
 * job whose server cannot be reached for one of those stays pending and is tried again.
 *
 * A row is closed before its message is sent, and the message before the folder is removed: a
 * hub that stops in between loses at most the message, never the result, which the log row holds.
 * Never throws; a failure is logged and the row tried again at the next tick, unless it ended.
 */

const COLLECT_INTERVAL_MS = 20_000;
// the status line is a few bytes, and each stream file holds at most one byte past its cap
const STATUS_TIMEOUT_MS = 15_000;
const STATUS_MAX_BYTES = 4_096;
const READ_TIMEOUT_MS = 30_000;
const STREAM_FILE_MAX_BYTES = SSH_STREAM_MAX_BYTES + 2;

const NO_RESULT = {
  missing:
    "the job's folder is not on the server, so the command was never started or its folder was removed; there is no result",
  lost: 'the job ended without leaving a result (the server may have restarted, or the job was killed); there is no result',
  serverGone: 'the server was deleted before the result was read; there is no result',
} as const;

// What was last said about a job that could not be collected, so a server that stays down is
// logged once, not at every tick.
const lastWarning = new Map<string, string>();

const warnOnce = (jobId: string, text: string): void => {
  if (lastWarning.get(jobId) === text) return;
  lastWarning.set(jobId, text);
  console.warn(`Detached ssh job ${jobId} could not be collected yet: ${text}`);
};

type ConnectableServer = { ok: true; target: ServerTarget } | { ok: false; message: string };

/*
 * The target of a server the collector may connect to, or why not: the checks of an ssh call that
 * do not depend on the agent (hubSsh.ts steps 2 to 5: the user's SSH switch, a key, the address
 * policy, a confirmed host key). The agent's access is left out on purpose.
 */
const connectableServer = async (userId: number, server: Server): Promise<ConnectableServer> => {
  const vetted = await vetServerAddress(userId, server.name, server.host);
  if (!vetted.ok) return { ok: false, message: vetted.message };
  try {
    const target = await usableTarget(userId, server.id);
    if (target.hostKey === null) {
      return {
        ok: false,
        message: `the host key of server "${server.name}" is not confirmed (or it changed since it was confirmed)`,
      };
    }
    return { ok: true, target: { ...target, address: vetted.address } };
  } catch (error) {
    if (error instanceof ServersError) return { ok: false, message: error.message };
    throw error;
  }
};

interface ClosedJob {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  rowOpen: boolean;
}

// Closes the job's log row with its result as hubSsh.ts closes an attached call's: scrubbed of the
// user's secret values, the row's own scrub the authority.
const closeWithOutput = async (
  userId: number,
  commandId: number,
  output: RunOutput,
): Promise<ClosedJob> => {
  const { exitCode, stdout, stderr, truncated } = output;
  const redactor = await loadRedactor(userId);
  // a cut stream may end in the first part of a secret: scrub it as one that is still growing
  const scrub = truncated ? redactor.settled : redactor.text;
  const shownStdout = scrub(stdout);
  const shownStderr = scrub(stderr);
  const logged = await finishCommand(commandId, {
    exitCode: truncated ? null : exitCode,
    output: combined(shownStdout, shownStderr),
    truncated,
  });
  return {
    exitCode: truncated ? null : exitCode,
    stdout: shownStdout,
    stderr: shownStderr,
    truncated,
    rowOpen: !logged.ok,
  };
};

const tellSession = async (row: PendingDetachedCommand, end: SshJobEnd): Promise<void> => {
  if (row.sessionId === null) {
    console.warn(`Detached ssh job ${row.jobId} ended, but its session is gone: nobody was told`);
    return;
  }
  try {
    await sendHubMessage(row.userId, row.sessionId, sshJobEndMessage(end), null);
  } catch (error) {
    console.error(
      `Telling session ${row.sessionId} of detached ssh job ${row.jobId} failed`,
      error,
    );
  }
};

// Closes the row as failed with `reason` and tells the session; true when the row was closed.
const settleWithoutResult = async (
  row: PendingDetachedCommand,
  serverName: string,
  reason: string,
): Promise<boolean> => {
  const closed = await failCommand(row.id, reason);
  if (!closed.ok) {
    console.error(`Closing detached ssh job ${row.jobId} failed`, closed.error);
    return false;
  }
  await tellSession(row, {
    jobId: row.jobId,
    serverName,
    command: row.command,
    outcome: { kind: 'lost', reason: `${closed.value.output}.` },
  });
  return true;
};

const runOnServer = async (
  target: ServerTarget,
  shell: string,
  limits: { timeoutMs: number; maxBytes: number },
): ReturnType<ReturnType<typeof serverConnector>['run']> =>
  serverConnector().run(target, { shell }, { ...limits, signal: new AbortController().signal });

// What came of one job at this pass: unreachable when nothing could be read, to try again later.
type Collected = 'pending' | 'ended' | 'unreachable';

const collectJob = async (
  row: PendingDetachedCommand,
  server: Server,
  target: ServerTarget,
): Promise<Collected> => {
  const status = await runOnServer(target, statusCommand(row.jobId), {
    timeoutMs: STATUS_TIMEOUT_MS,
    maxBytes: STATUS_MAX_BYTES,
  });
  if (!status.ok) {
    if (status.error.kind === 'hostKeyChanged') await markHostKeyChanged(row.userId, server.id);
    warnOnce(row.jobId, transportText(status.error, server.name));
    return 'unreachable';
  }
  const state = parseJobState(status.value.stdout);
  if (status.value.exitCode !== 0 || state === null) {
    warnOnce(row.jobId, 'the server did not answer the job status');
    return 'unreachable';
  }
  if (state.kind === 'running') return 'pending';
  if (state.kind === 'missing') {
    return (await settleWithoutResult(row, server.name, NO_RESULT.missing)) ? 'ended' : 'pending';
  }
  if (state.kind === 'lost') {
    const settled = await settleWithoutResult(row, server.name, NO_RESULT.lost);
    if (settled) await removeJob(row, target);
    return settled ? 'ended' : 'pending';
  }

  const limits = { timeoutMs: READ_TIMEOUT_MS, maxBytes: STREAM_FILE_MAX_BYTES };
  const out = await runOnServer(target, readStreamCommand(row.jobId, 'out'), limits);
  const err = await runOnServer(target, readStreamCommand(row.jobId, 'err'), limits);
  if (!out.ok || !err.ok || out.value.exitCode !== 0 || err.value.exitCode !== 0) {
    warnOnce(row.jobId, 'the result of the job could not be read');
    return 'unreachable';
  }
  const stdout = capUtf8Bytes(out.value.stdout, SSH_STREAM_MAX_BYTES);
  const stderr = capUtf8Bytes(err.value.stdout, SSH_STREAM_MAX_BYTES);
  const closed = await closeWithOutput(row.userId, row.id, {
    exitCode: state.exitCode,
    stdout: stdout.text,
    stderr: stderr.text,
    truncated: stdout.truncated || stderr.truncated,
  });
  await tellSession(row, {
    jobId: row.jobId,
    serverName: server.name,
    command: row.command,
    outcome: {
      kind: 'ended',
      answer: {
        exitCode: closed.exitCode,
        stdout: closed.stdout,
        stderr: closed.stderr,
        truncated: closed.truncated,
        logNote: closed.rowOpen ? 'Note: the server command log row could not be closed.' : null,
        detachedJobId: null,
      },
    },
  });
  await removeJob(row, target);
  return 'ended';
};

// Removes the job's folder; a failure leaves a few small files and is logged, not retried.
const removeJob = async (row: PendingDetachedCommand, target: ServerTarget): Promise<void> => {
  const removed = await runOnServer(target, removeJobCommand(row.jobId), {
    timeoutMs: STATUS_TIMEOUT_MS,
    maxBytes: STATUS_MAX_BYTES,
  });
  if (!removed.ok || removed.value.exitCode !== 0) {
    console.error(`Removing the folder of detached ssh job ${row.jobId} on its server failed`);
  }
};

// The pending jobs of one server, until one of them finds the server unreachable.
const collectServer = async (
  userId: number,
  serverId: number | null,
  rows: ReadonlyArray<PendingDetachedCommand>,
): Promise<number> => {
  const server =
    serverId === null ? null : await Server.findOne({ where: { id: serverId, userId } });
  let ended = 0;
  if (server === null) {
    for (const row of rows) {
      if (await settleWithoutResult(row, 'the deleted server', NO_RESULT.serverGone)) ended += 1;
    }
    return ended;
  }
  const connectable = await connectableServer(userId, server);
  if (!connectable.ok) {
    for (const row of rows) warnOnce(row.jobId, connectable.message);
    return 0;
  }
  for (const row of rows) {
    const collected = await collectJob(row, server, connectable.target);
    if (collected === 'ended') {
      ended += 1;
      lastWarning.delete(row.jobId);
    }
    if (collected === 'unreachable') break;
  }
  return ended;
};

let collecting = false;

/*
 * One pass over every pending detached job, a server at a time and the servers side by side.
 * Answers how many jobs it closed. A pass that starts while another runs does nothing (answers 0).
 * Never throws.
 */
export const collectDetachedJobs = async (): Promise<number> => {
  if (collecting) return 0;
  collecting = true;
  try {
    const pending = await pendingDetachedCommands();
    if (!pending.ok) {
      console.error('Reading the pending detached ssh jobs failed', pending.error);
      return 0;
    }
    // a job the hub is still starting has no folder yet
    const rows = pending.value.filter((row) => !isJobStarting(row.jobId));
    const byServer = new Map<string, Array<PendingDetachedCommand>>();
    for (const row of rows) {
      const key = `${row.userId}:${row.serverId ?? 'none'}`;
      byServer.set(key, [...(byServer.get(key) ?? []), row]);
    }
    const counts = await Promise.all(
      [...byServer.values()].map(async (group) => {
        const [first] = group;
        if (first === undefined) return 0;
        try {
          return await collectServer(first.userId, first.serverId, group);
        } catch (error) {
          console.error('Collecting detached ssh jobs failed', error);
          return 0;
        }
      }),
    );
    return counts.reduce((total, count) => total + count, 0);
  } finally {
    collecting = false;
  }
};

/*
 * Collects at once, without holding up the hub's start (a server may take ConnectTimeout to
 * answer), and then every COLLECT_INTERVAL_MS. The timer does not keep the process alive.
 */
export const startDetachedCollection = (): void => {
  const pass = (): void => {
    collectDetachedJobs().catch((error: unknown) => {
      console.error('Collecting detached ssh jobs failed', error);
    });
  };
  pass();
  setInterval(pass, COLLECT_INTERVAL_MS).unref();
};
