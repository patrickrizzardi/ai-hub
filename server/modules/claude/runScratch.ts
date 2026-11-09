/*
 * The sandbox scratch of each session's running agent process (confine.ts): where its /tmp and its
 * HOME, which inside the sandbox are /tmp and HOME's own path, really are in the hub's file system.
 * Noted when the process starts and forgotten when it exits, as its scratch is removed then, so only
 * a live run has one. share_image reads an image the agent saved there (images/share.ts).
 *
 * A leaf module: process memory, like the runs it follows. A session runs one agent process at a
 * time (sessions/turns.ts), so one entry per session.
 */

export interface RunScratch {
  // the hub's path of the folder the sandbox mounts at /tmp
  tmp: string;
  // HOME's path inside the sandbox, and the hub's path of the folder mounted there
  home: { inside: string; outside: string };
}

const scratches = new Map<string, RunScratch>();

export const noteRunScratch = (sessionId: string, scratch: RunScratch): void => {
  scratches.set(sessionId, scratch);
};

// Forgets the session's scratch, unless a later process of the session noted its own.
export const forgetRunScratch = (sessionId: string, scratch: RunScratch): void => {
  if (scratches.get(sessionId) === scratch) scratches.delete(sessionId);
};

export const runScratchOf = (sessionId: string): RunScratch | undefined => scratches.get(sessionId);
