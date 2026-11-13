import type { TransportError } from './transport';

/*
 * What a failed ssh start (the ControlMaster step) stands for. ssh exits with 255 when it could not
 * set the connection up, and the reason is in its message (LogLevel=ERROR keeps it to the failure
 * itself). Only this step is read this way: once the master is up, an exit code of any size,
 * 255 included, is the remote command's (directSsh.ts).
 */

const SSH_FAILURE_EXIT_CODE = 255;
const DETAIL_LIMIT = 300;
const FINGERPRINT = /SHA256:[A-Za-z0-9+/]+/;

// The server answered and said no, or the host is not the one pinned: retrying cannot help.
const REFUSED_MESSAGES = [
  'permission denied',
  'host key verification failed',
  'no matching host key type',
  'too many authentication failures',
  'authentication failed',
  'no supported authentication methods',
];

// Nothing (or nothing willing) answered at the network level: the host may come back.
const UNREACHABLE_MESSAGES = [
  'connection refused',
  'connection timed out',
  'operation timed out',
  'connection reset',
  'connection closed',
  'could not resolve hostname',
  'name or service not known',
  'temporary failure in name resolution',
  'no route to host',
  'network is unreachable',
  'kex_exchange_identification',
  'broken pipe',
];

const firstLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? '';

// The message with the paths the hub keeps private named by their folder only, and cut short.
const detailOf = (stderr: string, privatePaths: ReadonlyArray<string>): string => {
  let detail = firstLine(stderr);
  for (const path of privatePaths) detail = detail.replaceAll(path, '<hub-only>');
  return detail.slice(0, DETAIL_LIMIT);
};

/*
 * The transport failure an ssh run's end stands for, or null when it was the command's own end.
 * privatePaths are scrubbed from the detail. O(n) time in the message length.
 */
export const classifySshEnd = (
  exitCode: number,
  stderr: string,
  privatePaths: ReadonlyArray<string> = [],
): TransportError | null => {
  if (exitCode !== SSH_FAILURE_EXIT_CODE) return null;
  const lowered = stderr.toLowerCase();
  const detail = detailOf(stderr, privatePaths);
  // the key the server presented, when the message names it, is what the caller shows the person
  if (lowered.includes('remote host identification has changed')) {
    const fingerprint = FINGERPRINT.exec(stderr)?.[0];
    return fingerprint === undefined
      ? { kind: 'refused', detail }
      : { kind: 'hostKeyChanged', fingerprint };
  }
  if (REFUSED_MESSAGES.some((message) => lowered.includes(message))) {
    return { kind: 'refused', detail };
  }
  if (UNREACHABLE_MESSAGES.some((message) => lowered.includes(message))) {
    return { kind: 'unreachable', detail };
  }
  return { kind: 'unreachable', detail: detail === '' ? 'ssh exited with 255' : detail };
};
