import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { PROBE_MAX_LINES, probeCatalogText, probeNames } from '../../hostAccess/probes';
import {
  SSH_DEFAULT_TIMEOUT_SECONDS,
  SSH_MAX_TIMEOUT_SECONDS,
  SSH_STREAM_MAX_BYTES,
} from '../../hostAccess/sshLimits';
import { failure, signalOf, toolText } from './contract';
import type { HubOps } from './contract';
import type { HubToolLimits } from './settings';
import { sshAnswerText } from './ssh';

/*
 * The ssh_probe tool: one fixed, read-only look at one of the user's own servers (the work is
 * sessions/hubSsh.ts over hostAccess/, the probes are hostAccess/probes.ts). Granted by the user's
 * per-agent SSH access at either level (shared/validation/SshAccess.ts), never by the tool list or
 * the org chart, and every call checks that access again. The description lists the probes from the
 * registry, so a probe added there is described here at once
 * (.claude/rules/tool-descriptions.md).
 */

const KIB = 1024;

const describeTool = (maxCallSeconds: number): string =>
  `Look at one of the user's own servers over SSH with one fixed probe, and answer with the probe's standard output, its standard error and its exit code. A probe is a command the hub builds itself from the probe's name and arguments; you cannot give a command, a flag or a shell line, and a name or an argument that is not listed here is refused and nothing runs. The probes are:
${probeCatalogText()}
The call waits until the probe ends, then answers; one that has not ended after timeoutSeconds is stopped and the call is refused with a timeout. A probe that exits non-zero is still an answer: read the exit code. Each of standard output and standard error is cut at ${SSH_STREAM_MAX_BYTES / KIB} KiB; when either was cut, truncated is true, and the probe was ended where the cut fell and has no exit code (shown as none). Every call is recorded in the owner's server command log, with the output as scrubbed of the secret values the hub holds for the owner: a secret the hub does not hold is not scrubbed. You have this tool only while the user's SSH access for your agent is live, at the observe or the admin level; the user grants it on your agent's Tools tab for a set time or without a limit, and can end it at any time, after which every call is refused and runs nothing. A call is also refused, with the reason named and nothing run, when the user's SSH switch is off, when the server's private key is missing, when its host key has not been confirmed (or changed since it was confirmed), or when its address is not one the hub may connect to (the hub's own network is blocked). server is the name the user gave the server; an unknown name is refused with the names the user has. It changes nothing on the server. It cannot run any other command: with the admin level you also have the ssh tool for that. It cannot upload files (the ssh_fetch tool, at the admin level, copies one file from a server into your sandbox), open an interactive session, forward ports, or add or change servers, keys or access: the user does those in the app. The timeout is at most ${maxCallSeconds} seconds, the hub's limit on one tool call.`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: z
    .string()
    .min(1)
    .max(100)
    .describe(
      "Required. The name the user gave the server, exactly as the user wrote it; a name the user does not have is refused, and the refusal lists the user's server names",
    ),
  probe: z
    .string()
    .min(1)
    .max(100)
    .describe(
      `Required. The probe's name, one of: ${probeNames().join(', ')}. Any other name is refused with this list`,
    ),
  args: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional()
    .describe(
      `Optional. The probe's arguments by name, as the list above gives them (for example {"unit": "nginx.service", "lines": 200}); lines is a whole number from 1 to ${PROBE_MAX_LINES}. Left out, it means no arguments, which is right for a probe that takes none. A missing required argument, an argument the probe does not take, or a value that does not match is refused naming the argument`,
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

export const sshProbeTool = (
  ops: HubOps,
  limits: HubToolLimits,
): ReturnType<typeof tool<ReturnType<typeof inputShape>>> => {
  const maxCallSeconds = Math.floor(limits.waitMs / 1000);
  return tool(
    'ssh_probe',
    describeTool(maxCallSeconds),
    inputShape(maxCallSeconds),
    async (input, extra) => {
      try {
        const { server, probe, args, timeoutSeconds } = input as {
          server: string;
          probe: string;
          args?: Record<string, string | number>;
          timeoutSeconds?: number;
        };
        return toolText(
          sshAnswerText(
            await ops.sshProbe({ server, probe, args, timeoutSeconds, signal: signalOf(extra) }),
          ),
        );
      } catch (error) {
        return failure('ssh_probe refused', error);
      }
    },
  );
};
