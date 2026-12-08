import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginCommand, failCommand, finishCommand } from '../hostAccess/audit';
import {
  SSH_DEFAULT_TIMEOUT_SECONDS,
  SSH_FETCH_FOLDER,
  SSH_FETCH_MAX_BYTES,
} from '../hostAccess/sshLimits';
import { serverConnector } from '../hostAccess/serverConnector';
import { markHostKeyChanged } from '../hostAccess/serverHostKey';
import { runScratchOf } from '../claude/runScratch';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { placeNewFile } from '../sandbox/placeFile';
import { loadRedactor } from '../secrets/userRedactor';
import { checkSshAccess, refuse, resolveServer, transportText } from './hubSsh';

/*
 * The hub operation behind the ssh_fetch tool (claude/tools/sshFetch.ts): one file copied from one of
 * the user's servers into the calling agent's own sandbox /tmp, where it can Read it and share_image
 * it. Gated exactly as ssh at the admin level (hubSsh.ts: live access at admin, SSH switch on, server
 * by name, address policy, key and confirmed host key), over the same connection, and logged in the
 * server command log before anything is copied, closed with what was copied or why not.
 *
 * The copy is scp over SFTP (hostAccess/scpFetch.ts), so it needs no shell on the server and works
 * against Windows OpenSSH. The file lands in /tmp/ssh-fetch/<id>/<name>, a folder of its own per
 * call, so two fetches never overwrite each other; <name> is the remote file's name kept to safe
 * characters. A copy that fails or passes the cap leaves nothing behind.
 *
 * scp writes into a hub-only staging folder (mode 0700, under the hub's temp dir, which no sandbox
 * sees), never into the sandbox /tmp itself: the agent's processes are the hub's own OS user, so a
 * symlink it planted there would send the hub's write anywhere the hub can write. The finished copy
 * is then placed by sandbox/placeFile.ts, which follows no symlink.
 */

const MAX_REMOTE_PATH_CHARACTERS = 4096;
const MAX_NAME_CHARACTERS = 100;
// scp expands these on the remote side, which could name more than one file
const WILDCARD = /[*?[]/;
const MIB = 1024 * 1024;

// The remote file's name kept to characters safe in a local path, with its extension.
export const localNameOf = (remotePath: string): string => {
  const last = remotePath.split(/[\\/]/).findLast((part) => part !== '') ?? '';
  const safe = last.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (safe === '') return 'file';
  if (safe.length <= MAX_NAME_CHARACTERS) return safe;
  const dot = safe.lastIndexOf('.');
  const extension = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : '';
  return `${safe.slice(0, MAX_NAME_CHARACTERS - extension.length)}${extension}`;
};

// Why the path cannot be sent, or null.
export const pathProblem = (remotePath: string): string | null => {
  if (remotePath.trim() === '') return 'the path is empty';
  if (remotePath.length > MAX_REMOTE_PATH_CHARACTERS) {
    return `the path is longer than ${MAX_REMOTE_PATH_CHARACTERS} characters`;
  }
  // oxlint-disable-next-line no-control-regex -- a control character in a path is never a file's
  if (/[\u0000-\u001f]/.test(remotePath)) {
    return 'the path holds a control character or a line break';
  }
  if (WILDCARD.test(remotePath)) {
    return 'the path holds a wildcard (* ? [), and this copies exactly one file, named in full';
  }
  return null;
};

// What scp said, as the reason the copy failed.
export const copyFailure = (stderr: string, exitCode: number, remotePath: string): string => {
  const said = stderr.trim();
  if (exitCode === 0) return `${JSON.stringify(remotePath)} did not name exactly one regular file`;
  if (/not a regular file/i.test(said)) {
    return `${JSON.stringify(remotePath)} is a directory or not a regular file, and this copies one file only`;
  }
  if (/no such file|not found|cannot find|does not exist/i.test(said)) {
    return `there is no file at ${JSON.stringify(remotePath)} on the server`;
  }
  if (/permission denied/i.test(said)) {
    return `the server's SSH user may not read ${JSON.stringify(remotePath)} (permission denied)`;
  }
  return `the copy failed (exit code ${exitCode})${said === '' ? '' : `: ${said}`}`;
};

export const sshFetchOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'sshFetch'> => {
  const { userId, sessionId, agentId } = caller;
  return {
    sshFetch: async ({ server: serverName, path: remotePath, timeoutSeconds, signal }) => {
      await checkSshAccess('ssh_fetch', userId, agentId);
      const scratch = runScratchOf(sessionId);
      if (scratch === undefined) {
        throw refuse('ssh_fetch', 'your session has no running sandbox with a /tmp to copy into');
      }
      const problem = pathProblem(remotePath);
      if (problem !== null) throw refuse('ssh_fetch', problem);
      const { server, target, address } = await resolveServer('ssh_fetch', userId, serverName);

      const begun = await beginCommand({
        userId,
        sessionId,
        agentId,
        level: 'admin',
        serverId: server.id,
        grantId: null,
        probe: null,
        command: `ssh_fetch ${remotePath}`,
        reason: null,
        detached: false,
      });
      if (!begun.ok) {
        throw refuse('ssh_fetch', 'the command could not be written to the server command log');
      }
      const commandId = begun.value;
      const redactor = await loadRedactor(userId);
      const fail = async (text: string): Promise<HubToolError> => {
        const stored = await failCommand(commandId, text);
        return new HubToolError(
          `ssh_fetch failed: ${stored.ok ? stored.value.output : text}${stored.ok ? '' : ' (the log row could not be closed)'}`,
        );
      };

      const name = localNameOf(remotePath);
      const folderName = crypto.randomUUID();
      let staging: string | null = null;
      try {
        staging = await mkdtemp(join(tmpdir(), 'hub-ssh-fetch-'));
        const stagedPath = join(staging, name);
        const seconds = Math.min(
          timeoutSeconds ?? SSH_DEFAULT_TIMEOUT_SECONDS,
          Math.floor(limits.waitMs / 1000),
        );
        const ran = await serverConnector().copyFrom(
          { ...target, address },
          {
            localPath: stagedPath,
            remotePath,
            maxFileBytes: SSH_FETCH_MAX_BYTES,
            timeoutMs: seconds * 1000,
            signal: signal ?? new AbortController().signal,
          },
        );
        if (!ran.ok) {
          if (ran.error.kind === 'hostKeyChanged') await markHostKeyChanged(userId, server.id);
          throw await fail(redactor.text(transportText(ran.error, server.name)));
        }
        const { exitCode, stderr, bytes, overCap } = ran.value;
        if (overCap) {
          throw await fail(
            `${JSON.stringify(remotePath)} is larger than the ${SSH_FETCH_MAX_BYTES / MIB} MB this copies, so nothing was kept`,
          );
        }
        if (exitCode !== 0 || bytes === null) {
          throw await fail(redactor.text(copyFailure(stderr, exitCode, remotePath)));
        }
        // scp has ended and the staging folder is the hub's alone, so this is the size it checked
        const copied = await readFile(stagedPath);
        await placeNewFile(scratch.tmp, [SSH_FETCH_FOLDER, folderName], name, copied);
        const shown = `/tmp/${SSH_FETCH_FOLDER}/${folderName}/${name}`;
        const logged = await finishCommand(commandId, {
          exitCode: 0,
          output: `Copied ${copied.length} bytes to ${shown}`,
          truncated: false,
        });
        return {
          path: shown,
          bytes: copied.length,
          logNote: logged.ok ? null : 'Note: the server command log row could not be closed.',
        };
      } catch (error) {
        // a failure the copy did not report (staging, or placing it in a /tmp whose ssh-fetch folder
        // is a symlink or not a folder): the row is closed here
        if (error instanceof HubToolError) throw error;
        throw await fail(
          `the file could not be saved in your /tmp/${SSH_FETCH_FOLDER} (it must be a real folder, not a symlink)`,
        );
      } finally {
        if (staging !== null) await rm(staging, { recursive: true, force: true });
      }
    },
  };
};
