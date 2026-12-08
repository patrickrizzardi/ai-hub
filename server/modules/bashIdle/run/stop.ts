import { setTimeout as sleep } from 'node:timers/promises';
import type { IdleConfig } from './config';
import { ancestorsOf, readAllProcesses, treeOf } from './tree';

/*
 * Ends a process tree: SIGTERM to the process group `pid` leads (when it leads one) and to every
 * process of the tree, a wait of config.stopGraceMs for them to go, then SIGKILL to what is left.
 * The tree is found as in tree.ts treeOf, so a command whose shell is gone is still found by its
 * group. Refuses a pid that is the caller or one of its ancestors (the shell running the command,
 * the program that runs the agent), since stopping those ends the agent's own session.
 */

export type StopResult =
  { kind: 'stopped'; stopped: number } | { kind: 'nothing-running' } | { kind: 'own-session' };

const POLL_MS = 50;

const signalAll = (
  pid: number,
  members: ReadonlyArray<{ pid: number }>,
  signal: NodeJS.Signals,
): void => {
  // the group first, so what the members would start in the meantime is reached too
  for (const target of [-pid, ...members.map((member) => member.pid)]) {
    try {
      process.kill(target, signal);
    } catch {
      // already gone, or (for the group) no such group: either is the goal
    }
  }
};

/*
 * O(processes x (grace / POLL_MS)) time. Stops are the caller's choice and the pid is checked
 * against the caller's ancestors from one reading of the process table.
 */
export const stopTree = async (pid: number, config: IdleConfig): Promise<StopResult> => {
  const first = readAllProcesses();
  if (ancestorsOf(process.pid, first).includes(pid)) return { kind: 'own-session' };
  const members = treeOf(pid, first, [process.pid]);
  if (members.length === 0) return { kind: 'nothing-running' };

  signalAll(pid, members, 'SIGTERM');
  const deadlineMs = Date.now() + config.stopGraceMs;
  let remaining = members;
  while (remaining.length > 0 && Date.now() < deadlineMs) {
    await sleep(POLL_MS);
    remaining = treeOf(pid, readAllProcesses(), [process.pid]);
  }
  if (remaining.length > 0) {
    signalAll(pid, remaining, 'SIGKILL');
    // SIGKILL is not handled, so the next reading shows them gone; a short wait lets the kernel finish
    await sleep(POLL_MS);
  }
  return { kind: 'stopped', stopped: members.length };
};
