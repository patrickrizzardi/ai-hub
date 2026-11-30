// cspell:words utime stime cutime cstime
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * Reads the process tables the sampler needs from /proc (or another folder laid out the same way:
 * the tests' stand-in), and nothing else. One concern: turn Linux's text files into numbers.
 *
 * A process can end between the listing of /proc and the read of its files, or while its tree is
 * being walked. That is normal, not an error: a pid whose files cannot be read is left out.
 */

// USER_HZ, the unit of the CPU times in /proc/<pid>/stat: 100 on every Linux the hub runs on
export const CLOCK_TICKS_PER_SECOND = 100;
// the unit of the resident set size in /proc/<pid>/stat: the kernel's page size, 4 KiB on x86-64
// and arm64 (the hub's images)
const PAGE_BYTES = 4096;

export interface ProcessReading {
  pid: number;
  // the executable's name as the kernel keeps it (15 characters at most)
  name: string;
  parentPid: number;
  // CPU time the process has used, in clock ticks: its own user and system time plus that of the
  // children it has waited for. A child that ends between two readings leaves the table and its
  // time moves into its parent's waited-for time, so a tree's total never loses a short command
  cpuTicks: number;
  // resident memory, bytes
  rssBytes: number;
}

// /proc/<pid>/stat is `pid (comm) state ppid ...`; comm may hold spaces and parentheses, so the
// fields are counted from the last ')'. Field numbers are those of proc(5): ppid 4, utime 14,
// stime 15, cutime 16, cstime 17, rss 24. Null for text that is not a stat line.
export const parseStat = (text: string): ProcessReading | null => {
  const open = text.indexOf(' (');
  const close = text.lastIndexOf(')');
  if (open === -1 || close < open) return null;
  const pid = Number(text.slice(0, open));
  const fields = text.slice(close + 2).split(' ');
  // fields[0] is field 3 (state), so field n is fields[n - 3]
  const field = (n: number): number => Number(fields[n - 3]);
  const reading: ProcessReading = {
    pid,
    name: text.slice(open + 2, close),
    parentPid: field(4),
    cpuTicks: field(14) + field(15) + field(16) + field(17),
    rssBytes: field(24) * PAGE_BYTES,
  };
  const numbers = [reading.pid, reading.parentPid, reading.cpuTicks, reading.rssBytes];
  return numbers.every(Number.isFinite) ? reading : null;
};

/*
 * Every process the folder lists. O(p) reads of one small file each, p the processes in the hub's
 * container (a few hundred), all at once.
 */
export const readProcessTable = async (procRoot = '/proc'): Promise<Array<ProcessReading>> => {
  const names = await readdir(procRoot);
  const readings = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        try {
          return parseStat(await readFile(join(procRoot, name, 'stat'), 'utf8'));
        } catch {
          // gone since the listing: the process ended
          return null;
        }
      }),
  );
  return readings.filter((reading): reading is ProcessReading => reading !== null);
};

export interface ProcessTree {
  // the root and every process below it, each once, with its depth (the root is 0)
  members: Array<{ reading: ProcessReading; depth: number }>;
}

/*
 * The root process and all its descendants by parent pid, from a table read once. Empty when the
 * root is not in the table (it ended). O(p) time and memory.
 */
export const treeOf = (table: ReadonlyArray<ProcessReading>, rootPid: number): ProcessTree => {
  const root = table.find((reading) => reading.pid === rootPid);
  if (root === undefined) return { members: [] };
  const childrenOf = new Map<number, Array<ProcessReading>>();
  for (const reading of table) {
    const siblings = childrenOf.get(reading.parentPid);
    if (siblings === undefined) childrenOf.set(reading.parentPid, [reading]);
    else siblings.push(reading);
  }
  const members: ProcessTree['members'] = [{ reading: root, depth: 0 }];
  // a queue that is read as it grows: for...of on an array visits what is pushed meanwhile
  for (const parent of members) {
    for (const child of childrenOf.get(parent.reading.pid) ?? []) {
      if (child.pid !== rootPid) members.push({ reading: child, depth: parent.depth + 1 });
    }
  }
  return { members };
};

// The executable the sandbox's run starts as its main process (claude-agent-sdk's native binary).
const CLAUDE_CLI_NAME = 'claude';

/*
 * The processes the session's agent started: everything below its Claude CLI (a Bash tool, the
 * test run it started, a browser). Empty when the tree has no process named like the CLI (the run
 * has not started it yet). O(p) time and memory.
 */
export const toolProcesses = (tree: ProcessTree): Array<ProcessReading> => {
  const underCli = new Set<number>();
  let cliPid: number | null = null;
  const tools: Array<ProcessReading> = [];
  // the members are in breadth-first order, so a parent is always seen before its children
  for (const { reading } of tree.members) {
    if (cliPid === null) {
      if (reading.name === CLAUDE_CLI_NAME) cliPid = reading.pid;
      continue;
    }
    if (reading.parentPid === cliPid || underCli.has(reading.parentPid)) {
      underCli.add(reading.pid);
      tools.push(reading);
    }
  }
  return tools;
};

const COMMAND_LENGTH = 120;

/*
 * The command line of a process (its arguments joined by spaces, cut to 120 characters), or null
 * when it cannot be read (it ended, or it is a kernel thread with none).
 */
export const readCommand = async (pid: number, procRoot = '/proc'): Promise<string | null> => {
  try {
    const raw = await readFile(join(procRoot, String(pid), 'cmdline'), 'utf8');
    const command = raw.split('\0').join(' ').trim();
    return command === '' ? null : command.slice(0, COMMAND_LENGTH);
  } catch {
    return null;
  }
};

export interface MachineCpuTimes {
  // jiffies: all CPUs together, since boot
  busy: number;
  total: number;
  // logical CPUs
  cores: number;
}

/*
 * The first line of /proc/stat (`cpu user nice system idle iowait irq softirq steal ...`) is every
 * CPU's time since boot in clock ticks; a CPU is busy for all of it but idle and iowait. guest and
 * guest_nice are already inside user and nice, so they are not added again. Throws when the text
 * has no such line.
 */
export const parseMachineCpu = (text: string): MachineCpuTimes => {
  const lines = text.split('\n');
  const first = lines.find((line) => line.startsWith('cpu '));
  if (first === undefined) throw new Error('/proc/stat has no cpu line');
  const [user, nice, system, idle, iowait, irq, softirq, steal] = first
    .split(/\s+/)
    .slice(1, 9)
    .map(Number);
  const parts = [user, nice, system, idle, iowait, irq, softirq, steal ?? 0];
  if (parts.some((part) => part === undefined || !Number.isFinite(part))) {
    throw new Error('/proc/stat has a cpu line that is not numbers');
  }
  const [u = 0, n = 0, s = 0, idleTicks = 0, wait = 0, hardIrq = 0, softIrq = 0, stolen = 0] =
    parts;
  const total = u + n + s + idleTicks + wait + hardIrq + softIrq + stolen;
  return {
    busy: total - idleTicks - wait,
    total,
    cores: lines.filter((line) => /^cpu\d+ /.test(line)).length,
  };
};

export interface MachineMemory {
  usedBytes: number;
  totalBytes: number;
}

/*
 * /proc/meminfo: used is MemTotal less MemAvailable (the kernel's own estimate of what can be given
 * out without swapping), which is what `free` shows as "used" less cache. Throws when either line
 * is missing.
 */
export const parseMachineMemory = (text: string): MachineMemory => {
  const kibOf = (name: string): number => {
    const found = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text)?.[1];
    if (found === undefined) throw new Error(`/proc/meminfo has no ${name} line`);
    return Number(found) * 1024;
  };
  const totalBytes = kibOf('MemTotal');
  return { usedBytes: totalBytes - kibOf('MemAvailable'), totalBytes };
};

export const readMachine = async (
  procRoot = '/proc',
): Promise<{ cpu: MachineCpuTimes; memory: MachineMemory }> => {
  const [stat, meminfo] = await Promise.all([
    readFile(join(procRoot, 'stat'), 'utf8'),
    readFile(join(procRoot, 'meminfo'), 'utf8'),
  ]);
  return { cpu: parseMachineCpu(stat), memory: parseMachineMemory(meminfo) };
};
