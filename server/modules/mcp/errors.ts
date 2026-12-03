/*
 * A Connect that cannot start, as a caller can act on it: 'invalid' (a 400: what was entered or the
 * server's own setup, with a message that says what to change), 'conflict' (a 409: the server's
 * state) or 'unreachable' (a 502: the remote server could not be asked or answered unreadably). The text is written to be shown and never holds a secret.
 */
export class McpConnectError extends Error {
  readonly kind: 'invalid' | 'conflict' | 'unreachable';

  constructor(message: string, kind: 'invalid' | 'conflict' | 'unreachable') {
    super(message);
    this.kind = kind;
  }
}
