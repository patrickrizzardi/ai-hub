import { describeFailure } from '@/lib/failure';

import { ApiError } from '../../library/api/http';
import type { ServerRow } from '../api/types';
import type { ServerField } from './serverForm';
import { serverFields } from './serverForm';

/** The stable `code` a refusal from the servers and host-key routes carries, or null. */
export const codeOf = (error: ApiError | null): string | null => {
  const body = error?.body;
  if (
    typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    typeof body.code === 'string'
  ) {
    return body.code;
  }
  return null;
};

/** The dialog field a refusal names, with its message: a 400's issue path, or a taken name. */
export const fieldRefusal = (error: unknown): { field: ServerField; message: string } | null => {
  if (!(error instanceof ApiError)) {
    return null;
  }
  if (codeOf(error) === 'nameTaken') {
    return { field: 'name', message: error.message };
  }
  const issue = error.issues.find((candidate) =>
    serverFields.some((field) => field === candidate.path),
  );
  return issue === undefined ? null : { field: issue.path as ServerField, message: issue.message };
};

/**
 * The words for a refused host-key fetch or confirm: each kind the hub names, in the table the
 * mockup draws (1e), and the hub's own message for any other.
 */
export const hostKeyRefusal = (error: ApiError, server: ServerRow): string => {
  const target = `${server.host}:${server.port}`;
  switch (codeOf(error)) {
    case 'unreachable':
    case 'timeout':
      return `No answer from ${target} within 10 s. Check the server is up and that its firewall lets the hub in.`;
    case 'refused':
      return `${target} refused the connection. Check that the server runs SSH on that port.`;
    case 'blockedAddress':
      return `${server.host} is an internal address the hub won’t connect to. Use the server’s public name, or ask the hub admin to allow it.`;
    case 'notConfigured':
      return `${server.name} is not fully set up yet. Check its host, port, SSH user and key, then fetch again.`;
    case 'hostKeyMismatch':
      return 'The server’s host key changed between the fetch and the confirm. Fetch it again and compare.';
    default:
      return describeFailure(error).message;
  }
};
