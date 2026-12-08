import { z } from 'zod';
import { SSH_DEFAULT_TIMEOUT_SECONDS, SSH_MAX_TIMEOUT_SECONDS } from '../../hostAccess/sshLimits';

/*
 * The two input fields the ssh, ssh_fetch and ssh_probe tools share. What they mean for every one of
 * the three is said once in the ssh block (toolGroups/sshBlock.ts); the text here is only what the
 * fields themselves take.
 */

export const serverField = z
  .string()
  .min(1)
  .max(100)
  .describe("The server's name as the owner gave it");

// `detachedNote` is the one place a tool's timeout differs (the ssh tool's detached start).
export const timeoutField = (
  maxCallSeconds: number,
  detachedNote = '',
): z.ZodOptional<z.ZodNumber> =>
  z
    .number()
    .int()
    .min(1)
    .max(SSH_MAX_TIMEOUT_SECONDS)
    .optional()
    .describe(
      `Seconds before the call is stopped, connecting included. Left out: ${SSH_DEFAULT_TIMEOUT_SECONDS}. Capped at ${maxCallSeconds}, the hub's limit on one tool call.${detachedNote}`,
    );
