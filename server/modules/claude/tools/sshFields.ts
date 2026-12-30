import { z } from 'zod';
import { SSH_MAX_TIMEOUT_SECONDS } from '../../hostAccess/sshLimits';
import type { HubToolLimits } from './settings';

export const serverField = z.string().min(1).max(100);

export const maxCallSeconds = (limits: HubToolLimits): number => Math.floor(limits.waitMs / 1000);

const cappedNote = (callCapSeconds: number): string =>
  callCapSeconds < SSH_MAX_TIMEOUT_SECONDS ? `Capped at ${callCapSeconds}.` : '';

export const timeoutField = (
  callCapSeconds: number,
  detachedNote = '',
): z.ZodOptional<z.ZodNumber> => {
  const field = z.number().int().min(1).max(SSH_MAX_TIMEOUT_SECONDS).optional();
  const note = [cappedNote(callCapSeconds), detachedNote].filter((part) => part !== '').join(' ');
  return note === '' ? field : field.describe(note);
};
