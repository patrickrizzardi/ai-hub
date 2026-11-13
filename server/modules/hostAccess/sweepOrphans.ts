import { lstat, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { failed, succeeded } from './transport';
import type { Result } from './transport';
import { isHubOwnedFolder } from './workFolder';

/*
 * At hub start, before any connection: ends the ssh-agent and ssh master processes a crashed hub
 * left behind and empties the hub-only folder (workFolder.ts). A process belongs to the folder when
 * it is an ssh-agent or ssh program and its command line names a path inside it (the agent's \`-a <folder>/…/agent.sock\`, a master's
 * \`ControlPath=<folder>/…/cm\`); nothing else is touched. Without it an orphaned agent would hold a
 * server's private key until its own 1 hour limit (sshAgent.ts). Linux only (/proc), as the hub is.
 * O(processes) reads of /proc. A missing folder has nothing to empty. One that is not a real folder
 * of the hub's user (a symlink planted under the predictable name) is never emptied, since that
 * would empty wherever it points: the sweep answers notConfigured after ending the processes.
 * Errors come back as values.
 */

const PROGRAMS = new Set(['ssh', 'ssh-agent']);

const commandLineOf = async (pid: string): Promise<string> => {
  try {
    const raw = await Bun.file(`/proc/${pid}/cmdline`).text();
    return raw.replaceAll('\0', ' ');
  } catch {
    // the process ended between listing and reading
    return '';
  }
};

// the program is named by its path (sshBinaries.ts), so it is the file name that identifies it
const belongsTo = (commandLine: string, folder: string): boolean =>
  PROGRAMS.has(basename(commandLine.split(' ')[0] ?? '')) && commandLine.includes(`${folder}/`);

export const sweepOrphans = async (folder: string): Promise<Result<{ ended: number }>> => {
  let ended = 0;
  try {
    for (const entry of await readdir('/proc')) {
      if (!/^[0-9]+$/.test(entry) || Number(entry) === process.pid) continue;
      if (!belongsTo(await commandLineOf(entry), folder)) continue;
      try {
        process.kill(Number(entry), 'SIGKILL');
        ended += 1;
      } catch {
        // gone already, or not ours to end: either way not holding a key of this hub's
      }
    }
    const stats = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stats === null) return succeeded({ ended });
    if (!isHubOwnedFolder(stats)) {
      return failed({
        kind: 'notConfigured',
        detail: `${folder} is not a folder owned by the hub's user; it was left as it is`,
      });
    }
    const left = await readdir(folder);
    await Promise.all(
      left.map(async (name) => rm(join(folder, name), { recursive: true, force: true })),
    );
    return succeeded({ ended });
  } catch (error) {
    return failed({ kind: 'notConfigured', detail: `sweeping ${folder} failed: ${String(error)}` });
  }
};
