import { RowUpdatedMessageSchema } from '@shared/validation/RowUpdated';
import * as v from 'valibot';

import type { RowUpdated } from './types';

/** The fields the library's schemas read as `Date` that arrive as ISO strings. */
const dateFields = new Set(['createdAt', 'updatedAt']);

/**
 * Reads one socket frame as a rowUpdated message, or null for anything else the socket sends.
 * The frame is checked against the shared schema, which declares a library row's dates as `Date`;
 * the check runs on a copy with those fields revived, and the message handed back is the frame as
 * it arrived, dates as ISO strings, the same shape as a REST row. A session's row declares its
 * times as strings already (Session.ts), so it is checked as it arrived.
 */
export const readRowUpdated = (data: unknown): RowUpdated | null => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    const plain = JSON.parse(data) as { kind?: unknown } | null;
    const checked: unknown =
      plain?.kind === 'session'
        ? plain
        : JSON.parse(data, (key, value: unknown) =>
            dateFields.has(key) && typeof value === 'string' ? new Date(value) : value,
          );
    return v.safeParse(RowUpdatedMessageSchema, checked).success ? (plain as RowUpdated) : null;
  } catch {
    return null;
  }
};
