import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  SSH_DEFAULT_TIMEOUT_SECONDS,
  SSH_MAX_COMMAND_CHARACTERS,
  SSH_MAX_TIMEOUT_SECONDS,
  SSH_STREAM_MAX_BYTES,
} from '../../hostAccess/sshLimits';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, SshAnswer } from './contract';
import type { HubToolLimits } from './settings';

/*
 * The ssh tool: one command on one of the user's own servers (the work is sessions/hubSsh.ts over
 * hostAccess/). Granted only by the user's per-agent SSH access at the admin level
 * (shared/validation/SshAccess.ts; the observe level gets ssh_probe, sshProbe.ts, only), never by the
 * tool list or the org chart, and every call checks that access and its level again.
 *
 * The description is everything the calling agent knows about the tool
 * (.claude/rules/tool-descriptions.md): what it does and returns, every refusal it can get, what it
 * cannot do, and when the answer arrives.
 */

const KIB = 1024;

const describeTool = (maxCallSeconds: number): string =>
  `Run one command on one of the user's own servers over SSH, and answer with its standard output, its standard error and its exit code. The command is handed to the login shell of the server's SSH user as one line (pipes, redirects and && work), with no terminal and nothing on standard input, so a command that waits for input gets none and ends. The call waits until the command ends, then answers; one that has not ended after timeoutSeconds is stopped and the call is refused with a timeout. A command that exits non-zero is still an answer: read the exit code. Each of standard output and standard error is cut at ${SSH_STREAM_MAX_BYTES / KIB} KiB; when either was cut, truncated is true, and the command was ended where the cut fell and has no exit code (shown as none). It changes whatever the command changes on that server, and nothing on the hub. Every call is recorded in the owner's server command log, with the command and its output as scrubbed of the secret values the hub holds for the owner: a secret the hub does not hold is not scrubbed, so do not print one. You have this tool only while the user's SSH access for your agent is live at the admin level; at the observe level you have ssh_probe only, which runs the hub's fixed probes. The user grants the access and sets its level on your agent's Tools tab for a set time or without a limit, and can end it or lower it to observe at any time, after which every call is refused and runs nothing. A call is also refused, with the reason named and nothing run, when the user's SSH switch is off, when its private key is missing, when its host key has not been confirmed (or changed since it was confirmed), or when its address is not one the hub may connect to (the hub's own network is blocked). server is the name the user gave the server; an unknown name is refused with the names the user has. It cannot upload or download files, open an interactive session, forward ports, run a command in the background after the call returns, or add or change servers, keys or access: the user does those in the app. The timeout is at most ${maxCallSeconds} seconds, the hub's limit on one tool call.`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: z
    .string()
    .min(1)
    .max(100)
    .describe(
      "Required. The name the user gave the server, exactly as the user wrote it; a name the user does not have is refused, and the refusal lists the user's server names",
    ),
  command: z
    .string()
    .min(1)
    .max(SSH_MAX_COMMAND_CHARACTERS)
    .describe(
      `Required. The command line to run, 1 to ${SSH_MAX_COMMAND_CHARACTERS} characters, run by the SSH user's login shell; an empty one is refused`,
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

// The answer's text: the exit code, whether the output was cut, then each stream.
export const sshAnswerText = (answer: SshAnswer): string =>
  [
    `Exit code: ${answer.exitCode ?? 'none (the output was cut and the command ended)'}`,
    `Truncated: ${answer.truncated ? `yes (each stream was cut at ${SSH_STREAM_MAX_BYTES / KIB} KiB)` : 'no'}`,
    ...(answer.logNote === null ? [] : [answer.logNote]),
    '--- stdout ---',
    answer.stdout,
    '--- stderr ---',
    answer.stderr,
  ].join('\n');

export const sshTool = (
  ops: HubOps,
  limits: HubToolLimits,
): ReturnType<typeof tool<ReturnType<typeof inputShape>>> => {
  const maxCallSeconds = Math.floor(limits.waitMs / 1000);
  return tool(
    'ssh',
    describeTool(maxCallSeconds),
    inputShape(maxCallSeconds),
    async (input, extra) => {
      try {
        const { server, command, timeoutSeconds } = input as {
          server: string;
          command: string;
          timeoutSeconds?: number;
        };
        return toolText(
          sshAnswerText(
            await ops.ssh({ server, command, timeoutSeconds, signal: signalOf(extra) }),
          ),
        );
      } catch (error) {
        return failure('ssh refused', error);
      }
    },
  );
};
