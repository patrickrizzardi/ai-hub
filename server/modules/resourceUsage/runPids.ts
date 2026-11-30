/*
 * The processes of the sessions' runs the hub has going: the pid of each run's bwrap child, as the
 * hub's own /proc shows it, and the session it belongs to. confine.ts records the pid when it
 * spawns the run and forgets it when the process exits or fails to start; the resource sampler
 * (sampler.ts) walks /proc from these pids to find each session's process tree. In memory only: a
 * run does not outlive the hub process (a restart ends every sandbox, main.ts reconcileRuns), so
 * nothing needs to survive one.
 *
 * Keyed by pid, so two runs of one session that overlap while one ends and the next starts stay
 * apart; the pid is released at exit, and the kernel does not reuse it before the hub has reaped it.
 */

const sessionOfPid = new Map<number, string>();

export const noteRunPid = (pid: number, sessionId: string): void => {
  sessionOfPid.set(pid, sessionId);
};

export const forgetRunPid = (pid: number): void => {
  sessionOfPid.delete(pid);
};

// The live runs, as [bwrap pid, session id] pairs. O(n) time and memory in the live runs: a copy.
export const liveRunPids = (): Array<[number, string]> => [...sessionOfPid];
