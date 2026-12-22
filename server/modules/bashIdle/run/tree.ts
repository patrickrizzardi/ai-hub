import { readdirSync, readFileSync } from 'node:fs';

/*
 * Reads the process table from /proc. Needs nothing but Node's built-ins (the whole run/ folder is
 * bound into the sandbox and runs there, bun being the only program it can count on).
 *
 * A process tree here is the processes under a root pid plus, when the root leads a process group,
 * every member of that group and what they started. The group is what stays after the shell that
 * led it is gone, which is how an unfinished command is still found once the call has returned.
 */

// Linux counts CPU time in clock ticks of 10 ms (CLK_TCK is 100 on every Linux the hub runs on).
const MS_PER_TICK = 10;

export interface ProcessInfo {
  pid: number;
  parentPid: number;
  groupId: number;
  sessionId: number;
  // the kernel's process state letter: R, S, D, T, Z (zombie) and so on
  state: string;
  // when the process started, in ticks after boot: tells a pid's reuse from the same process
  startTicks: number;
  // CPU time the process itself used
  cpuMs: number;
  // CPU time of the children it has waited for
  childCpuMs: number;
}

// One /proc/<pid>/stat line; null when the process is gone or the line is not one.
export const parseStat = (pid: number, line: string): ProcessInfo | null => {
  const afterName = line.slice(line.lastIndexOf(')') + 2).split(' ');
  const [state, parentPid, groupId, sessionId] = afterName;
  const numeric = (index: number): number => Number(afterName[index]);
  const info = {
    pid,
    state: state ?? '',
    parentPid: Number(parentPid),
    groupId: Number(groupId),
    sessionId: Number(sessionId),
    startTicks: numeric(19),
    cpuMs: (numeric(11) + numeric(12)) * MS_PER_TICK,
    childCpuMs: (numeric(13) + numeric(14)) * MS_PER_TICK,
  };
  const fields = [
    info.parentPid,
    info.groupId,
    info.sessionId,
    info.startTicks,
    info.cpuMs,
    info.childCpuMs,
  ];
  return info.state === '' || fields.some((field) => !Number.isFinite(field)) ? null : info;
};

export const readProcess = (pid: number): ProcessInfo | null => {
  try {
    return parseStat(pid, readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    // the process exited between the listing and the read
    return null;
  }
};

// O(processes) time and memory.
export const readAllProcesses = (): Array<ProcessInfo> =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map((name) => readProcess(Number(name)))
    .filter((info): info is ProcessInfo => info !== null);

// The command line of a process, or [] when it cannot be read.
export const argvOf = (pid: number): Array<string> => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      .split('\0')
      .filter((part) => part !== '');
  } catch {
    return [];
  }
};

/*
 * The live processes of the tree under rootPid, never counting `exclude` (the watcher itself).
 * The roots are rootPid and every member of group rootPid; the tree is those and all their
 * descendants. Zombies are left out: they use nothing and are not running. O(processes) time.
 */
export const treeOf = (
  rootPid: number,
  all: ReadonlyArray<ProcessInfo>,
  exclude: ReadonlyArray<number> = [],
  sessionId: number | null = null,
): Array<ProcessInfo> => {
  const inSession = (info: ProcessInfo): boolean =>
    sessionId === null || info.sessionId === sessionId;
  const inTree = new Set<number>(
    all
      .filter((info) => info.pid === rootPid || info.groupId === rootPid)
      .filter(inSession)
      .map((info) => info.pid),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const info of all) {
      if (!inTree.has(info.pid) && inSession(info) && inTree.has(info.parentPid)) {
        inTree.add(info.pid);
        grew = true;
      }
    }
  }
  return all.filter(
    (info) => inTree.has(info.pid) && info.state !== 'Z' && !exclude.includes(info.pid),
  );
};

// The pids from `pid` up to the top of the process table, `pid` first.
export const ancestorsOf = (pid: number, all: ReadonlyArray<ProcessInfo>): Array<number> => {
  const byPid = new Map(all.map((info) => [info.pid, info]));
  const chain: Array<number> = [];
  for (
    let current = byPid.get(pid);
    current !== undefined && !chain.includes(current.pid);
    current = byPid.get(current.parentPid)
  ) {
    chain.push(current.pid);
  }
  return chain;
};

/*
 * Adds up the CPU a changing set of processes uses. Each sample is the set alive at that moment;
 * a process that left in between is no longer in it, so its CPU is taken from what its parent
 * reports for waited-for children. The first sample sets the baseline. A process counted both ways is counted twice, which can only
 * make the tree look busier, never idler.
 */
export interface CpuMeter {
  // adds one sample of the tree and returns the CPU time used since the first, in ms
  add: (members: ReadonlyArray<ProcessInfo>) => number;
}

export const createCpuMeter = (): CpuMeter => {
  const lastSeen = new Map<number, { cpuMs: number; childCpuMs: number }>();
  let total = 0;
  let sampled = false;
  return {
    add: (members) => {
      for (const { pid, cpuMs, childCpuMs } of members) {
        const before = lastSeen.get(pid);
        // what a process used before the first sample is not the watch's; one that appears later
        // used all its CPU time during the watch
        const knownCpuMs = before?.cpuMs ?? (sampled ? 0 : cpuMs);
        const knownChildCpuMs = before?.childCpuMs ?? (sampled ? 0 : childCpuMs);
        total += Math.max(0, cpuMs - knownCpuMs) + Math.max(0, childCpuMs - knownChildCpuMs);
        lastSeen.set(pid, { cpuMs, childCpuMs });
      }
      sampled = true;
      return total;
    },
  };
};
