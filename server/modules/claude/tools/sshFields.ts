import { z } from 'zod';
import { SSH_DEFAULT_TIMEOUT_SECONDS, SSH_MAX_TIMEOUT_SECONDS } from '../../hostAccess/sshLimits';

export const serverField = z
  .string()
  .min(1)
  .max(100)
  .describe("The server's name as the owner gave it");

const cappedNote = (maxCallSeconds: number): string =>
  maxCallSeconds < SSH_MAX_TIMEOUT_SECONDS
    ? ` Capped at ${maxCallSeconds}, the hub's limit on one tool call.`
    : '';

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
      `Seconds before the call is stopped, connecting included. Left out: ${SSH_DEFAULT_TIMEOUT_SECONDS}.${cappedNote(maxCallSeconds)}${detachedNote}`,
    );
