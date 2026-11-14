import type Server from '../../database/models/Server';
import type { RunOutput, ServerTarget, TransportError } from './transport';
import { finishCommand } from './audit';
import { vetServerAddress } from './serverAddress';
import { ServersError } from './serversErrors';
import { usableTarget } from './servers';
import { loadRedactor } from '../secrets/userRedactor';

/*
 * What the ssh tool's attached run (sessions/hubSsh.ts) and the collection of a detached one
 * (sessions/sshJobs.ts) both do with a server and with what a command left: the checks that make a
 * server connectable, the words for a transport failure, and the closing of a log row with the two
 * streams, scrubbed of the secret values the hub holds for the user.
 */

// Between standard output and standard error in the one text a log row holds.
const STDERR_MARKER = '--- stderr ---';

// What a failed connect or run is told as.
export const transportText = (error: TransportError, serverName: string): string => {
  if (error.kind === 'hostKeyChanged') {
    return `server "${serverName}" presented a different host key (${error.fingerprint}) from the one the user confirmed, so the connection was refused. The user must look at the server's host key and confirm it again`;
  }
  if (error.kind === 'timeout') return 'the command did not finish in time and was stopped';
  if (error.kind === 'cancelled') return 'the call was stopped before the command finished';
  if (error.kind === 'blockedAddress') return 'the address is blocked';
  if (error.kind === 'notConfigured') return error.detail;
  if (error.kind === 'refused') return `the server refused the connection: ${error.detail}`;
  if (error.kind === 'unreachable') return `the server could not be reached: ${error.detail}`;
  return 'the server needs a login first';
};

export type ConnectableServer =
  | { ok: true; target: ServerTarget }
  // `message` is written to be shown to the user
  | { ok: false; message: string };

/*
 * The server's target, or why it cannot be connected to, checked in this order: the address policy
 * allows its address (serverAddress.ts keeps an internal address from a user who is not the hub
 * admin), the server is usable (a key is set and the user's SSH switch is on: servers.ts
 * usableTarget; the risk box is advice, not a gate) and its host key is confirmed. Never throws for
 * a refusal.
 */
export const connectableServer = async (
  userId: number,
  server: Server,
): Promise<ConnectableServer> => {
  const vetted = await vetServerAddress(userId, server.name, server.host);
  if (!vetted.ok) return { ok: false, message: vetted.message };
  let target: ServerTarget;
  try {
    target = await usableTarget(userId, server.id);
  } catch (error) {
    if (error instanceof ServersError) return { ok: false, message: error.message };
    throw error;
  }
  if (target.hostKey === null) {
    return {
      ok: false,
      message: `the host key of server "${server.name}" is not confirmed (or it changed since it was confirmed). The user confirms it on the server's page`,
    };
  }
  return { ok: true, target: { ...target, address: vetted.address } };
};

const combined = (stdout: string, stderr: string): string =>
  stderr === ''
    ? stdout
    : `${stdout}${stdout.endsWith('\n') || stdout === '' ? '' : '\n'}${STDERR_MARKER}\n${stderr}`;

export interface ClosedCommand {
  // null when the hub ended the command, so it has no exit code of its own (transport.ts)
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  // true when the log row could not be closed
  rowOpen: boolean;
}

/*
 * Closes the command's log row with what it left. What the caller shows is what the log stored,
 * scrubbed of the user's secret values: the row's own scrub is the authority, the streams' is the
 * same redactor.
 */
export const closeWithOutput = async (
  userId: number,
  commandId: number,
  output: RunOutput,
): Promise<ClosedCommand> => {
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
