import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import { attempt } from './errors';
import type { NoteResult } from './errors';

/*
 * The record of which RELEVANCE notes each session has been sent (sessionNoteInjections, migration
 * 97), the store the relevance pick decides with (sessions/relevance.ts), as the rules' is
 * sessions/ruleInjections.ts. Recording is also the decision: one INSERT ... ON CONFLICT DO
 * NOTHING, which returns only the rows it inserted, so of two calls racing for the same note in the
 * same session exactly one gets it back, and a note a session was sent once is never sent again.
 */

export interface RecordedNote {
  id: number;
  // the note's owner, who must also own the session (the composite foreign keys refuse otherwise)
  userId: number;
}

/*
 * Records each note as sent in the session and answers the ids this call recorded; a note already
 * recorded for the session is left out. A refusal (the database failed, nothing was recorded) is a
 * 'failed' result, never a throw. One statement: O(n) time and memory in the notes given.
 */
export const recordNoteInjections = async (
  sessionId: string,
  notes: Array<RecordedNote>,
): Promise<NoteResult<Set<number>>> =>
  attempt(async () => {
    const inserted = await sequelize.query<{ noteId: number }>(
      `INSERT INTO "sessionNoteInjections" ("sessionId", "noteId", "userId", "createdAt")
       SELECT $1::uuid, note.id, note."userId", now()
       FROM unnest($2::bigint[], $3::bigint[]) AS note (id, "userId")
       ON CONFLICT DO NOTHING
       RETURNING "noteId"`,
      {
        bind: [sessionId, notes.map((note) => note.id), notes.map((note) => note.userId)],
        type: QueryTypes.SELECT,
      },
    );
    return new Set(inserted.map((row) => row.noteId));
  });

export const forgetNoteInjections = async (
  sessionId: string,
  noteIds: Array<number>,
): Promise<NoteResult<void>> =>
  attempt(async () => {
    await sequelize.query(
      `DELETE FROM "sessionNoteInjections" WHERE "sessionId" = $1::uuid AND "noteId" = ANY($2::bigint[])`,
      { bind: [sessionId, noteIds], type: QueryTypes.DELETE },
    );
  });
