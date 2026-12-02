import type {
  McpConnectResult,
  McpOAuthFailureCode,
  McpServerView,
} from '@shared/validation/McpServer';
import { mcpOAuthFailureMessages } from '@shared/validation/McpServer';

/** The Connect this dialog started: the result the server held then, so a newer one ends the wait. */
export interface ConnectAttempt {
  readonly resultAtStart: string | null;
  /** When it began (ms), which bounds the 10 minute wait. */
  readonly startedAt: number;
}

export const WAIT_RAN_OUT = 'You did not finish signing in within 10 minutes.';

export type Connection =
  | { readonly kind: 'notConnected' }
  | { readonly kind: 'connecting' }
  | {
      readonly kind: 'connected';
      readonly expiresAt: string | null;
      readonly signedInAt: string | null;
    }
  | { readonly kind: 'disconnecting' }
  | { readonly kind: 'expired'; readonly expiredAt: string }
  | {
      readonly kind: 'failed';
      readonly reason: McpOAuthFailureCode | null;
      /** One line of what the provider said, or the wait's own words; null when it said nothing. */
      readonly detail: string | null;
    };

const failedOf = (result: McpConnectResult): Connection => ({
  kind: 'failed',
  reason: result.reason,
  detail: result.detail,
});

const isExpired = (server: McpServerView, now: number): string | null => {
  const expiresAt = server.oauthExpiresAt;
  if (expiresAt === null || server.oauthRenewable) {
    return null;
  }
  return Date.parse(expiresAt) <= now ? expiresAt : null;
};

/** The Connect this dialog started, as the row shows it; null once it no longer decides the row. */
const attemptConnection = (
  result: McpConnectResult | null,
  attempt: ConnectAttempt,
  waitEnded: 'timeout' | 'stopped' | null,
): Connection | null => {
  if ((result?.at ?? null) !== attempt.resultAtStart) {
    return result !== null && !result.ok ? failedOf(result) : null;
  }
  if (waitEnded === 'timeout') {
    return { kind: 'failed', reason: null, detail: WAIT_RAN_OUT };
  }
  return waitEnded === 'stopped' ? null : { kind: 'connecting' };
};

/** A server that holds a sign-in: connected, expired, or Disconnect pressed. */
const heldConnection = (server: McpServerView, disconnect: boolean, now: number): Connection => {
  if (disconnect) {
    return { kind: 'disconnecting' };
  }
  const expiredAt = isExpired(server, now);
  if (expiredAt !== null) {
    return { kind: 'expired', expiredAt };
  }
  const result = server.oauthConnectResult;
  return {
    kind: 'connected',
    expiresAt: server.oauthExpiresAt,
    signedInAt: result?.ok === true ? result.at : null,
  };
};

/**
 * What the Connection row says. A Connect this dialog started is Connecting until the server holds
 * a newer result (the pushed row), the wait runs out or the owner stops it; its failure shows even
 * over a sign-in that still works (it was left as it was), where an old failure does not.
 * Disconnect pressed on a connected server shows until the save applies it. A dialog the callback
 * opened (`landedFailure`) shows the failure it landed with even over a sign-in that still works.
 */
export const connectionOf = ({
  server,
  attempt,
  disconnect,
  waitEnded,
  landedFailure,
  now,
}: {
  readonly server: McpServerView | null;
  readonly attempt: ConnectAttempt | null;
  readonly disconnect: boolean;
  /** The 10 minutes ran out, or the owner pressed Stop waiting. */
  readonly waitEnded: 'timeout' | 'stopped' | null;
  /** The provider's callback sent the owner here with a failure: the hub's stored result is shown. */
  readonly landedFailure: boolean;
  readonly now: number;
}): Connection => {
  const result = server?.oauthConnectResult ?? null;
  const attempted = attempt === null ? null : attemptConnection(result, attempt, waitEnded);
  if (attempted !== null) {
    return attempted;
  }
  if (server?.auth === 'oauth') {
    // a failed Connect left the old sign-in working, and the callback that just landed must say so
    return landedFailure && result !== null && !result.ok
      ? failedOf(result)
      : heldConnection(server, disconnect, now);
  }
  // an old failure shows only on a server with no sign-in, and not after this dialog's own Stop
  return result !== null && !result.ok && attempt === null
    ? failedOf(result)
    : { kind: 'notConnected' };
};

/** The words of a failed Connect: what the provider said, else the hub's wording of the reason. */
export const failureWords = (
  reason: McpOAuthFailureCode | null,
  detail: string | null,
  host: string,
): { readonly lead: string; readonly quote: string | null } => {
  if (reason === null) {
    return { lead: 'The sign-in failed.', quote: detail };
  }
  if (detail !== null) {
    return { lead: `The sign-in failed. ${host} said:`, quote: detail };
  }
  return { lead: mcpOAuthFailureMessages[reason], quote: null };
};

/** The badge on a server's card: its sign-in in words. */
export const authBadgeOf = (
  server: McpServerView,
  now: number,
): { readonly tone: 'neutral' | 'ok' | 'warn' | 'crit'; readonly label: string } => {
  if (server.auth === 'key') {
    return { tone: 'neutral', label: 'key set' };
  }
  if (server.auth === 'oauth') {
    return isExpired(server, now) === null
      ? { tone: 'ok', label: 'OAuth connected' }
      : { tone: 'warn', label: 'OAuth expired' };
  }
  if (server.oauthConnectResult?.ok === false) {
    return { tone: 'crit', label: 'OAuth failed' };
  }
  if (server.oauthSettings !== null || server.oauthConnectResult !== null) {
    return { tone: 'neutral', label: 'OAuth not connected' };
  }
  return { tone: 'neutral', label: 'no key' };
};

/** "15:42 today", or "3 Dec at 15:42" on another day: a clock time, never "soon". */
export const whenWords = (iso: string, now: number): string => {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (at.toDateString() === new Date(now).toDateString()) {
    return `${time} today`;
  }
  const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${day} at ${time}`;
};

/** "2 Dec at 14:42": when a sign-in happened, always with its day. */
export const dayAtWords = (iso: string): string => {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${time}`;
};
