import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SSH_FETCH_FOLDER, SSH_FETCH_MAX_BYTES } from '../../hostAccess/sshLimits';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, SshFetchAnswer } from './contract';
import type { HubToolLimits } from './settings';
import { serverField, timeoutField } from './sshFields';

/*
 * The ssh_fetch tool: one file copied from one of the user's own servers into the agent's sandbox
 * /tmp (the work is sessions/hubSshFetch.ts over hostAccess/scpFetch.ts). Granted exactly as the ssh
 * tool is, by the user's per-agent SSH access at the admin level (shared/validation/SshAccess.ts),
 * never by the tool list or the org chart; every call checks that access and its level again.
 *
 * The description and the ssh block (toolGroups/sshBlock.ts) are everything the calling agent knows
 * about the tool: the block says what the three server tools share, the description what this one
 * copies, where, and what it refuses.
 */

const MIB = 1024 * 1024;
const MAX_PATH_CHARACTERS = 4096;

const describeTool = (): string =>
  `Copy one file from one of the owner's servers into your own sandbox over SFTP, so it needs no shell on the server and works against Windows OpenSSH and Linux alike; answers with the path of the copy and its size in bytes. The file is copied as it is, whatever its type, to /tmp/${SSH_FETCH_FOLDER}/<id>/<name>, in a folder of its own for each call, where <name> is the remote file's name with every character outside letters, digits, dot, dash and underscore changed to an underscore. The copy is removed when your run ends: Read it, or show it with share_image, before you finish. It copies one regular file, at most ${SSH_FETCH_MAX_BYTES / MIB} MB; a larger file, a path that names no file, a directory and a file the SSH user may not read are each refused with the reason named, and nothing is kept. It is also refused when your session has no running sandbox, or when /tmp/${SSH_FETCH_FOLDER} exists as anything but a real folder (a symlink, a file). It reads from the server and changes nothing on it, and nothing on the hub but the copy.`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: serverField,
  path: z
    .string()
    .min(1)
    .max(MAX_PATH_CHARACTERS)
    .describe(
      "One file's path as the server's own file system names it, with no wildcard (* ? [) and no control character: /home/me/shot.png on Linux, C:/Users/me/shot.png on Windows (forward slashes are safest), ~/shot.png for the SSH user's home. A relative path starts at that home",
    ),
  timeoutSeconds: timeoutField(maxCallSeconds),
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
  return tool('ssh_fetch', describeTool(), inputShape(maxCallSeconds), async (input, extra) => {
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
  });
};
