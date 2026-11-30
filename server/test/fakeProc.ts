// cspell:words utime stime cutime cstime
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * A stand-in for /proc in a folder of a test's own, laid out as Linux lays it out (a numbered folder
 * per process with `stat` and `cmdline`, and /proc/stat and /proc/meminfo at the top), so the
 * resource sampler's real readers (modules/resourceUsage/procTree.ts) parse real text. A process
 * that "ends" is removed by `end`, which is what the sampler sees when one goes mid-walk.
 */

export interface FakeProcess {
  pid: number;
  parentPid: number;
  name?: string;
  // clock ticks
  utime?: number;
  stime?: number;
  cutime?: number;
  cstime?: number;
  // pages of 4096 bytes
  rssPages?: number;
  cmdline?: Array<string>;
}

export interface FakeProc {
  root: string;
  set: (process: FakeProcess) => Promise<void>;
  end: (pid: number) => Promise<void>;
  setMachine: (machine: {
    // user nice system idle iowait irq softirq steal
    cpu: [number, number, number, number, number, number, number, number];
    cores: number;
    memTotalKib: number;
    memAvailableKib: number;
  }) => Promise<void>;
  stop: () => Promise<void>;
}

// the stat line of proc(5): fields 4 to 24 after the state, of which the ones read are set
export const statLine = (process: FakeProcess): string => {
  const fields = Array.from({ length: 21 }, () => 0);
  fields[0] = process.parentPid;
  fields[10] = process.utime ?? 0;
  fields[11] = process.stime ?? 0;
  fields[12] = process.cutime ?? 0;
  fields[13] = process.cstime ?? 0;
  fields[20] = process.rssPages ?? 0;
  return `${process.pid} (${process.name ?? 'proc'}) S ${fields.join(' ')} 0 0 0`;
};

export const startFakeProc = async (): Promise<FakeProc> => {
  const root = await mkdtemp(join(tmpdir(), 'fake-proc-'));
  return {
    root,
    set: async (process) => {
      await mkdir(join(root, String(process.pid)), { recursive: true });
      await writeFile(join(root, String(process.pid), 'stat'), statLine(process));
      await writeFile(
        join(root, String(process.pid), 'cmdline'),
        `${(process.cmdline ?? [process.name ?? 'proc']).join('\0')}\0`,
      );
    },
    end: async (pid) => {
      await rm(join(root, String(pid)), { recursive: true, force: true });
    },
    setMachine: async ({ cpu, cores, memTotalKib, memAvailableKib }) => {
      const perCore = Array.from({ length: cores }, (_, index) => `cpu${index} ${cpu.join(' ')}`);
      await writeFile(
        join(root, 'stat'),
        [`cpu  ${cpu.join(' ')}`, ...perCore, 'intr 1'].join('\n'),
      );
      await writeFile(
        join(root, 'meminfo'),
        `MemTotal:       ${memTotalKib} kB\nMemFree:        1 kB\nMemAvailable:   ${memAvailableKib} kB\n`,
      );
    },
    stop: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
};
