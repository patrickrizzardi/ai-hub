import type { ApiError } from '../../library/api/http';
import { issueFor } from '../../secrets/components/dialogParts';

/** The paths a refusal of the SSH place names, each shown under its own field. */
export const sshFieldPaths = ['ssh', 'ssh.serverId', 'ssh.port', 'ssh.path'] as const;

/**
 * Whether a refusal is about the SSH server picked, though it names no field: the hub answers 404
 * "No such server" for a server that is not the owner's, and 409 (SSH switched off, no key, host
 * key not confirmed) with the missing thing in its message. A 404 "No such MCP server" is about the
 * MCP server itself, so it is not this.
 */
const refusesPickedServer = (error: ApiError): boolean =>
  error.issues.length === 0 &&
  (error.status === 409 || (error.status === 404 && error.message === 'No such server'));

/** What the hub said against the SSH server picker, or null. */
export const sshServerError = (error: ApiError | null): string | null => {
  if (error === null) {
    return null;
  }
  return (
    issueFor(error, 'ssh.serverId') ??
    issueFor(error, 'ssh') ??
    (refusesPickedServer(error) ? error.message : null)
  );
};

/** The refusal the dialog's foot still has to show: none while the SSH server field shows it. */
export const refusalForFoot = (error: ApiError | null, sshChosen: boolean): ApiError | null =>
  sshChosen && error !== null && refusesPickedServer(error) ? null : error;
