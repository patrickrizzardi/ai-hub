import type { BoardConflict } from '@shared/validation/Board';
import { BoardConflictSchema } from '@shared/validation/Board';
import * as v from 'valibot';

import { ApiError } from '../../library/api/http';

/**
 * A board 409 as `{ error, current }`: the message to show and the fresh row the hub holds for the
 * card or plan, read from the body the shared ApiError keeps. Null for any other failure.
 */
export const conflictOf = (error: unknown): BoardConflict | null => {
  if (!(error instanceof ApiError) || error.status !== 409) {
    return null;
  }
  const parsed = v.safeParse(BoardConflictSchema, error.body);
  return parsed.success ? parsed.output : null;
};
