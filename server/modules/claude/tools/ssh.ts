import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SSH_MAX_COMMAND_CHARACTERS, SSH_STREAM_MAX_BYTES } from '../../hostAccess/sshLimits';
import { failure, signalOf, toolText } from './contract';
import type { HubOps, SshAnswer } from './contract';
import type { HubToolLimits } from './settings';
import { serverField, timeoutField } from './sshFields';

/*
 * The ssh tool: one command on one of the user's own servers (the work is sessions/hubSsh.ts over
 * hostAccess/). Granted only by the user's per-agent SSH access at the admin level
 * (shared/validation/SshAccess.ts; the observe level gets ssh_probe, sshProbe.ts, only), never by the
 * tool list or the org chart, and every call checks that access and its level again.
 *
 * The description and the ssh block (toolGroups/sshBlock.ts) are everything the calling agent knows
 * about the tool: the block says what the three server tools share (access, refusals, the log, the
 * output cut), the description what this one does, and when a detached answer arrives.
 */

const KIB = 1024;

const describeTool = (): string =>
  `Run one command on one of the owner's servers over SSH. It changes whatever the command changes on that server, and nothing on the hub. The command goes to the SSH user's login shell as one line (pipes, redirects and && work), with no terminal and empty standard input, so a command that waits for input ends.

With detached true the command is started on the server so that it keeps running after this call returns and after a hub restart, and the call answers at once with a job id, no output and no exit code. It has no time limit and no input; each stream is kept up to ${SSH_STREAM_MAX_BYTES / KIB} KiB, past which it is ended the next time it writes. When it ends, the hub reads its exit code and output from the server and sends them to you as a hub message naming the job id, even when this run or your access has ended meanwhile; the message waits while the owner's SSH switch is off or the server cannot be reached. The server needs sh, base64 and head, and the job keeps its files in the SSH user's home under .cache/chief-hub-jobs until the hub has read them. You cannot stop, list or read a detached job: you can only wait for the message.`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: serverField,
  command: z.string().min(1).max(SSH_MAX_COMMAND_CHARACTERS).describe('The command line to run'),
  timeoutSeconds: timeoutField(
    maxCallSeconds,
    ' With detached true it limits only the connecting and the start, never the command.',
  ),
  detached: z
    .boolean()
    .optional()
    .describe(
      'Left out: false. true for a command that restarts a server, runs long or may outlast this call',
    ),
});

// The answer's text: the exit code, whether the output was cut, then each stream.
export const sshAnswerText = (answer: SshAnswer): string =>
  answer.detachedJobId === null
    ? attachedAnswerText(answer)
    : detachedAnswerText(answer.detachedJobId);

// What a detached call answers: the job is started, and its result comes later.
const detachedAnswerText = (jobId: string): string =>
  [
    `Detached job ${jobId} is started on the server and keeps running without this call.`,
    'Its exit code and output will reach you as a hub message naming this job id when it ends, even if the hub restarts before then.',
  ].join('\n');

const attachedAnswerText = (answer: SshAnswer): string =>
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
  return tool('ssh', describeTool(), inputShape(maxCallSeconds), async (input, extra) => {
    try {
      const { server, command, timeoutSeconds, detached } = input as {
        server: string;
        command: string;
        timeoutSeconds?: number;
        detached?: boolean;
      };
      return toolText(
        sshAnswerText(
          await ops.ssh({ server, command, timeoutSeconds, detached, signal: signalOf(extra) }),
        ),
      );
    } catch (error) {
      return failure('ssh refused', error);
    }
  });
};
