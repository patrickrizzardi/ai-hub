/*
 * A failure whose message is safe to show a client: it is sent as the error event's message as
 * written. Any other error reaches the client only as a fixed text, because database and SDK
 * errors carry SQL and file paths.
 */
export class TurnError extends Error {
  override readonly name = 'TurnError';
  // the stall watchdog stopped the turn and it had to be killed, so it ended with no result
  // (runWatch.ts)
  readonly stalled: boolean;

  constructor(message: string, options: { cause?: unknown; stalled?: boolean } = {}) {
    super(message, { cause: options.cause });
    this.stalled = options.stalled ?? false;
  }
}

// The text a failure's error event carries: a TurnError's own message, else a fixed one.
export const publicMessage = (e: unknown): string =>
  e instanceof TurnError ? e.message : 'The run failed';
