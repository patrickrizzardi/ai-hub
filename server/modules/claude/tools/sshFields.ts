import { z } from 'zod';
import { SSH_MAX_TIMEOUT_SECONDS } from '../../hostAccess/sshLimits';

export const serverField = z.string().min(1).max(100);

const cappedNote = (maxCallSeconds: number): string =>
  maxCallSeconds < SSH_MAX_TIMEOUT_SECONDS ? `Capped at ${maxCallSeconds}.` : '';

export const timeoutField = (
  maxCallSeconds: number,
  detachedNote = '',
): z.ZodOptional<z.ZodNumber> => {
  const field = z.number().int().min(1).max(SSH_MAX_TIMEOUT_SECONDS).optional();
  const note = [cappedNote(maxCallSeconds), detachedNote].filter((part) => part !== '').join(' ');
  return note === '' ? field : field.describe(note);
};
