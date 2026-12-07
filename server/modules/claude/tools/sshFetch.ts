import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  SSH_DEFAULT_TIMEOUT_SECONDS,
  SSH_FETCH_FOLDER,
  SSH_FETCH_MAX_BYTES,
  SSH_MAX_TIMEOUT_SECONDS,
} from '../../hostAccess/sshLimits';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, SshFetchAnswer } from './contract';
import type { HubToolLimits } from './settings';

/*
 * The ssh_fetch tool: one file copied from one of the user's own servers into the agent's sandbox
 * /tmp (the work is sessions/hubSshFetch.ts over hostAccess/scpFetch.ts). Granted exactly as the ssh
 * tool is, by the user's per-agent SSH access at the admin level (shared/validation/SshAccess.ts),
 * never by the tool list or the org chart; every call checks that access and its level again.
 *
 * The description is everything the calling agent knows about the tool
 * (.claude/rules/tool-descriptions.md): what it does and returns, every refusal it can get, what it
 * cannot do, and when the answer arrives.
 */

const MIB = 1024 * 1024;
const MAX_PATH_CHARACTERS = 4096;

const describeTool = (maxCallSeconds: number): string =>
  `Copy one file from one of the user's own servers over SSH into your own sandbox, and answer with the path of the copy and its size in bytes. Use it to get a screenshot or any other file off a server (a Windows or a Linux one) so you can look at it with Read and show it with share_image; do not print a file as base64 through the ssh tool. The file is copied as it is, whatever its type, and lands at /tmp/${SSH_FETCH_FOLDER}/<id>/<name>, in a folder of its own for each call, where <name> is the remote file's name with every character outside letters, digits, dot, dash and underscore changed to an underscore. That is inside your sandbox /tmp, a place share_image accepts, and it is removed when your run ends, so share or Read it before you finish. The copy is made over SFTP, so it needs no shell on the server and works against Windows OpenSSH and Linux alike. It copies one regular file, at most ${SSH_FETCH_MAX_BYTES / MIB} MB; a larger file, a path that names no file, a directory, a path with a wildcard (* ? [) and a file the server's SSH user may not read are each refused with the reason named, and nothing is kept. The call waits until the copy ends, then answers; one that has not ended after timeoutSeconds is stopped and refused with a timeout. It reads from the server and changes nothing on it, and nothing on the hub but the copy. Every call is recorded in the owner's server command log, as the path and the size or the reason it failed. You have this tool only while the user's SSH access for your agent is live at the admin level, the same access that gives you the ssh tool; at the observe level you have ssh_probe only. The user grants the access and sets its level on your agent's Tools tab for a set time or without a limit, and can end it or lower it at any time, after which every call is refused and copies nothing. A call is also refused, with the reason named and nothing copied, when the user's SSH switch is off, when the server's private key is missing, when its host key has not been confirmed (or changed since it was confirmed), when its address is not one the hub may connect to (the hub's own network is blocked), or when your session has no running sandbox. If you made /tmp/${SSH_FETCH_FOLDER} yourself as anything but a real folder (a symlink, a file), the copy is refused and not saved. server is the name the user gave the server; an unknown name is refused with the names the user has. It cannot upload a file to a server, copy a directory or several files at once, run a command (that is the ssh tool), resume a copy, or add or change servers, keys or access: the user does those in the app. The timeout is at most ${maxCallSeconds} seconds, the hub's limit on one tool call.`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: z
    .string()
    .min(1)
    .max(100)
    .describe(
      "Required. The name the user gave the server, exactly as the user wrote it; a name the user does not have is refused, and the refusal lists the user's server names",
    ),
  path: z
    .string()
    .min(1)
    .max(MAX_PATH_CHARACTERS)
    .describe(
      `Required. The path of one file on the server, 1 to ${MAX_PATH_CHARACTERS} characters, as the server's own file system names it, with no wildcard: /home/me/shot.png on Linux, C:/Users/me/shot.png (forward slashes are safest) on Windows, ~/shot.png for the SSH user's home folder. A relative path is taken from the SSH user's home folder. A path that names no file or a directory is refused`,
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(SSH_MAX_TIMEOUT_SECONDS)
    .optional()
    .describe(
      `Optional. A whole number of seconds from 1 to ${SSH_MAX_TIMEOUT_SECONDS}; left out it is ${SSH_DEFAULT_TIMEOUT_SECONDS}. It also limits the connecting. A value above ${maxCallSeconds}, the hub's limit on one tool call, is cut to ${maxCallSeconds}`,
    ),
});

export const sshFetchAnswerText = (answer: SshFetchAnswer): string =>
  [
    `Copied ${answer.bytes} bytes to ${answer.path}`,
    'Read it, or share it with share_image, before your run ends.',
    ...(answer.logNote === null ? [] : [answer.logNote]),
  ].join('\n');

export const sshFetchTool = (
  ops: HubOps,
  limits: HubToolLimits,
): ReturnType<typeof tool<ReturnType<typeof inputShape>>> => {
  const maxCallSeconds = Math.floor(limits.waitMs / 1000);
  return tool(
    'ssh_fetch',
    describeTool(maxCallSeconds),
    inputShape(maxCallSeconds),
    async (input, extra) => {
      try {
        const { server, path, timeoutSeconds } = input as {
          server: string;
          path: string;
          timeoutSeconds?: number;
        };
        return toolText(
          sshFetchAnswerText(
            await ops.sshFetch({ server, path, timeoutSeconds, signal: signalOf(extra) }),
          ),
        );
      } catch (error) {
        return failure('ssh_fetch refused', error);
      }
    },
  );
};
