/*
 * The sandbox scratch of each session's running agent process (confine.ts): where its /tmp and its
 * HOME, which inside the sandbox are /tmp and HOME's own path, really are in the hub's file system.
 * Noted when the process starts and forgotten when it exits, as its scratch is removed then, so only
 * a live run has one. share_image reads an image the agent saved there, or its tool results saved in
 * its resume folder (images/share.ts).
 *
 * A leaf module: process memory, like the runs it follows. A session runs one agent process at a
 * time (sessions/turns.ts), so one entry per session. onRunScratchEnd lets the browser driver
 * (browserDriver/drives.ts) finalise a session's drive when its run's scratch is forgotten, which
 * runs before the scratch's folder is dropped.
 */

export interface RunScratch {
  // the hub's path of the folder the sandbox mounts at /tmp
  tmp: string;
  // HOME's path inside the sandbox, and the hub's path of the folder mounted there
  home: { inside: string; outside: string };
  // this run's SDK resume folder (CLAUDE_CONFIG_DIR, bound into the sandbox at its own path); absent
  // when the run has none. The SDK saves an MCP tool's image results under its tool-results folders.
  resumeDir?: string;
}

const scratches = new Map<string, RunScratch>();
const endListeners = new Set<(sessionId: string) => void>();

// Calls `listener` with the session's id each time a run's scratch is forgotten.
export const onRunScratchEnd = (listener: (sessionId: string) => void): void => {
  endListeners.add(listener);
};

export const noteRunScratch = (sessionId: string, scratch: RunScratch): void => {
  scratches.set(sessionId, scratch);
};

// Forgets the session's scratch, unless a later process of the session noted its own.
export const forgetRunScratch = (sessionId: string, scratch: RunScratch): void => {
  if (scratches.get(sessionId) !== scratch) return;
  scratches.delete(sessionId);
  for (const listener of endListeners) listener(sessionId);
};

export const runScratchOf = (sessionId: string): RunScratch | undefined => scratches.get(sessionId);
