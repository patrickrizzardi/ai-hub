import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { probeCatalogText } from '../../hostAccess/probes';
import { failure, signalOf, toolText } from './contract';
import type { HubOps } from './contract';
import type { HubToolLimits } from './settings';
import { sshAnswerText } from './ssh';
import { serverField, timeoutField } from './sshFields';

/*
 * The ssh_probe tool: one fixed, read-only look at one of the user's own servers (the work is
 * sessions/hubSsh.ts over hostAccess/, the probes are hostAccess/probes.ts). Granted by the user's
 * per-agent SSH access at either level (shared/validation/SshAccess.ts), never by the tool list or
 * the org chart, and every call checks that access again. The description lists the probes from the
 * registry, so a probe added there is described here at once; what the three server tools share is
 * in the ssh block (toolGroups/sshBlock.ts).
 */

const describeTool = (): string =>
  `Run one fixed, read-only probe on one of the owner's servers over SSH; it changes nothing on the server. A probe is a command the hub builds from the probe's name and arguments: you cannot give a command, a flag or a shell line, and a name or an argument not listed here is refused and nothing runs. The probes are:
${probeCatalogText()}`;

const inputShape = (maxCallSeconds: number): Record<string, z.ZodType> => ({
  server: serverField,
  probe: z.string().min(1).max(100).describe("The probe's name from the list in the description"),
  args: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional()
    .describe(
      `The probe's arguments by name, as the list gives them (for example {"unit": "nginx.service", "lines": 200}). Left out: none, right for a probe that takes none. A missing required argument, an argument the probe does not take or a value that does not match is refused naming the argument`,
    ),
  timeoutSeconds: timeoutField(maxCallSeconds),
});

export const sshProbeTool = (
  ops: HubOps,
  limits: HubToolLimits,
): ReturnType<typeof tool<ReturnType<typeof inputShape>>> => {
  const maxCallSeconds = Math.floor(limits.waitMs / 1000);
  return tool('ssh_probe', describeTool(), inputShape(maxCallSeconds), async (input, extra) => {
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
  });
};
