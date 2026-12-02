/*
 * A Connect that cannot start, as a caller can act on it: 'invalid' (a 400: what was entered or the
 * server's own setup, with a message that says what to change) or 'conflict' (a 409: the server's
 * state). The text is written to be shown and never holds a secret.
 */
export class McpConnectError extends Error {
  readonly kind: 'invalid' | 'conflict';

  constructor(message: string, kind: 'invalid' | 'conflict') {
    super(message);
    this.kind = kind;
  }
}
