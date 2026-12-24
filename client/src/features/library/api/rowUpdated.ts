import { RowUpdatedMessageSchema } from '@shared/validation/RowUpdated';
import * as v from 'valibot';

import type { RowUpdated } from './types';

/**
 * The fields the library's schemas read as `Date` that arrive as ISO strings: the notes' (Note.ts),
 * and the last two a notes cleanup's (NoteCleanup.ts, whose notes carry dates too). Left out, every
 * such frame fails the schema and is dropped.
 */
const dateFields = new Set([
  'createdAt',
  'updatedAt',
  'expiresAt',
  'lastConfirmedAt',
  'archivedAt',
  'proposedAt',
  'decidedAt',
]);

/** The kinds whose schemas declare their times as strings already, so their frames are checked as they arrived. */
const stringTimeKinds = new Set([
  'session',
  'libraryChange',
  'task',
  'taskTodo',
  'taskTodoRemoved',
  'boardPlan',
  'lesson',
  'planReview',
  'hubSuggestion',
  'planReview',
  'secret',
  'account',
  'worktree',
  'serviceInstance',
  'serviceSettings',
  'services',
  'serviceAttachment',
  'serviceAttachmentRemoved',
  'serviceInstanceRemoved',
  'toolchain',
  'server',
  'sshAccess',
  'question',
  'reaction',
  'walkthrough',
  'backup',
  'scheduledJob',
  'scheduledJobRemoved',
  'scheduledRun',
  'pullVerdict',
  'pull',
]);

/**
 * Reads one socket frame as a rowUpdated message, or null for anything else the socket sends.
 * The frame is checked against the shared schema, which declares a library row's dates as `Date`;
 * the check runs on a copy with those fields revived, and the message handed back is the frame as
 * it arrived, dates as ISO strings, the same shape as a REST row. A session's, a library
 * change's and a board row declare their times as strings already (Session.ts, LibraryChange.ts,
 * Board.ts), so those are checked as they arrived. So do a secret's and an account's (Secret.ts,
 * Account.ts), a worktree's (Worktree.ts), the services' rows (Services.ts, an attachment's in
 * ServiceAttachment.ts, whose instance carries times too), a toolchain's (Toolchains.ts) and a question's
 * (SessionQuestion.ts): checked through the
 * revival, their string times would fail the schema and every one of those pushes would be dropped.
 */
export const readRowUpdated = (data: unknown): RowUpdated | null => {
  if (typeof data !== 'string') {
    return null;
  }
  try {
    const plain = JSON.parse(data) as { kind?: unknown } | null;
    const checked: unknown =
      typeof plain?.kind === 'string' && stringTimeKinds.has(plain.kind)
        ? plain
        : JSON.parse(data, (key, value: unknown) =>
            dateFields.has(key) && typeof value === 'string' ? new Date(value) : value,
          );
    return v.safeParse(RowUpdatedMessageSchema, checked).success ? (plain as RowUpdated) : null;
  } catch {
    return null;
  }
};
