/*
 * What the browser driver's functions answer across the module's edge: a value, or a message the
 * agent is shown. Nothing thrown leaves the module (fail-fast rule: errors are values at a boundary).
 */

export type DriveResult<Value> = { ok: true; value: Value } | { ok: false; message: string };

export const driveOk = <Value>(value: Value): DriveResult<Value> => ({ ok: true, value });

export const driveRefused = (message: string): { ok: false; message: string } => ({
  ok: false,
  message,
});

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'an unexpected error';
