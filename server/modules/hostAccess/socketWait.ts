import { lstat } from 'node:fs/promises';

const POLL_MS = 5;

/*
 * Waits for a unix socket to appear at `path`: true once it does, false when `gaveUp` settles first
 * (the process that should have made it exited) or `limitMs` passes. A socket is made after the
 * process behind it has done its work (ssh-agent listening, ssh logged in), so its appearance is
 * the readiness signal. O(limitMs / POLL_MS) stat calls.
 */
export const waitForSocket = async (
  path: string,
  gaveUp: Promise<unknown>,
  limitMs: number,
): Promise<boolean> => {
  const state = { gaveUp: false };
  gaveUp
    .finally(() => {
      state.gaveUp = true;
    })
    .catch(() => undefined);
  const deadline = Date.now() + limitMs;
  while (!state.gaveUp && Date.now() < deadline) {
    const stats = await lstat(path).catch(() => null);
    if (stats?.isSocket() === true) return true;
    await Bun.sleep(POLL_MS);
  }
  return false;
};
