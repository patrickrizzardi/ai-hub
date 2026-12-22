import { appendFileSync, readlinkSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { IdleConfig } from './config';
import { createIdleTracker } from './idle';
import { returnedCallText } from './messages';
import { fileSize, readOutputFrom } from './output';
import { writeGroupState } from './state';
import { argvOf, createCpuMeter, readAllProcesses, readProcess, treeOf } from './tree';

/*
 * The guard of one Bash call. The hub's pre-call hook puts a line in front of every command that
 * starts `hub-run guard $$` in the background, so the guard knows the shell that runs the command
 * (the CLI starts each call as its own session and process group leader, so the shell's pid is also
 * its group's id). Every poll it looks at the shell's whole tree: the CPU it uses and the size of
 * the file the shell's output goes to. When for config.idleMs the tree has used under cpuPercent of
 * a core and the output has not grown, it appends the returned-call text (messages.ts) to that
 * output and kills the shell, so the call returns with that text while the command's processes,
 * which are not the shell, go on in their group. A command piped into `tail` or `head` writes
 * nothing until it ends, which is why CPU counts on its own.
 *
 * It leaves when the shell has gone, which it checks every SHELL_CHECK_MS so a quick command does
 * not leave a guard behind. The guard is in a session of its own (the hook starts it under setsid),
 * so it is not in the tree it watches and a kill of the command's group does not reach it.
 */

const SHELL_CHECK_MS = 250;
// CPU is judged over this long, or the idle time when that is shorter
const CPU_WINDOW_MS = 30_000;

// The path the shell's output goes to, or null when it is not a file we can measure.
const shellOutputPath = (shellPid: number): string | null => {
  try {
    const target = readlinkSync(`/proc/${shellPid}/fd/1`);
    return fileSize(target) === null ? null : target;
  } catch {
    return null;
  }
};

// True when the tree holds a hub-wait, which watches its own idleness and is not to be returned too.
const holdsHubWait = (members: ReadonlyArray<{ pid: number }>, programPath: string): boolean =>
  members.some(({ pid }) => {
    const argv = argvOf(pid);
    return argv.some((argument, index) => argument === programPath && argv[index + 1] === 'wait');
  });

/*
 * Watches `shellPid` until it ends or the call is returned. programPath is this program's own path
 * (how a hub-wait is told from other processes). O(processes) time per sample; O(1) memory.
 */
export const runGuard = async (
  shellPid: number,
  config: IdleConfig,
  programPath: string,
): Promise<void> => {
  const shell = readProcess(shellPid);
  if (shell === null) return;
  if (shell.groupId !== shellPid) {
    throw new Error(`The shell ${shellPid} does not lead its process group, so it is not guarded`);
  }
  const meter = createCpuMeter();
  const startedAtMs = Date.now();
  const tracker = createIdleTracker({
    startMs: startedAtMs,
    cpuPercent: config.cpuPercent,
    windowMs: Math.max(2 * config.pollMs, Math.min(config.idleMs, CPU_WINDOW_MS)),
  });
  const tickMs = Math.min(SHELL_CHECK_MS, config.pollMs);
  let nextSampleAtMs = startedAtMs;

  for (;;) {
    const current = readProcess(shellPid);
    // gone, or the pid has been given to another process
    if (current === null || current.state === 'Z' || current.startTicks !== shell.startTicks) {
      return;
    }
    const nowMs = Date.now();
    if (nowMs >= nextSampleAtMs) {
      nextSampleAtMs = nowMs + config.pollMs;
      const members = treeOf(shellPid, readAllProcesses(), [process.pid], shell.sessionId);
      const outputPath = shellOutputPath(shellPid);
      const { idleMs } = tracker.observe(
        {
          nowMs,
          cpuMsTotal: meter.add(members),
          outputBytes: outputPath === null ? null : fileSize(outputPath),
        },
        holdsHubWait(members, programPath),
      );
      if (idleMs >= config.idleMs) {
        returnCall({ shellPid, idleMs, outputPath, config });
        return;
      }
    }
    await sleep(tickMs);
  }
};

// Records the idle report, tells the agent in the call's own output and ends the shell.
const returnCall = ({
  shellPid,
  idleMs,
  outputPath,
  config,
}: {
  shellPid: number;
  idleMs: number;
  outputPath: string | null;
  config: IdleConfig;
}): void => {
  const shown =
    outputPath === null ? { text: '', omittedBytes: 0, size: 0 } : readOutputFrom(outputPath, 0);
  writeGroupState(config.stateDir, shellPid, { idleReports: 1, outputFile: outputPath });
  // through the shell's own descriptor, so the text lands where the CLI reads the call's result
  appendFileSync(
    `/proc/${shellPid}/fd/1`,
    `${returnedCallText({ idleMs, groupId: shellPid, shown, outputPath })}\n`,
  );
  process.kill(shellPid, 'SIGKILL');
};
