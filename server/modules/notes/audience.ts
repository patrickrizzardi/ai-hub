import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Note from '../../database/models/Note';
import type { NoteAttributes, NoteTrigger } from '../../../shared/validation/Note';
import { attempt } from './errors';
import type { NoteResult } from './errors';

/*
 * Which notes one agent's session in one project may see: the one rule every consumer of notes
 * (the always-on header block, the relevance picker, the agent's note tools, the budget) asks, so
 * none of them can disagree. A note is in the audience when all of these hold:
 *
 *  - it is the user's, and not archived, and not expired (`expiresAt` is empty or after `now`;
 *    a note past its date is out of every audience from that moment, before the expiry pass
 *    archives it);
 *  - it is global (it names no project) or the session's project is one of the projects it names
 *    (noteProjects): a session with no project sees global notes only, and a note never reaches a
 *    session whose project is not in its set;
 *  - it is the agent's own note, or it is shared with every agent ('all'), or it is shared by role
 *    ('role') and the agent holds one of the roles it is shared with right now: a role removed
 *    from the agent, or deleted, takes the note out of the audience at once, because the
 *    agent's roles are read at the query, not remembered.
 *
 * Another agent's private note ('none') is never in the audience. Nothing here asks whether the
 * agent is the user's: the user's id scopes every row, so a foreign agent id matches nothing of
 * the user's own and sees only what the user shares with every agent.
 */

export interface AudienceScope {
  userId: number;
  agentId: number;
  // the session's project; null for a session with no project
  projectId: number | null;
}

const audienceRule = (agentColumn: string): string => `
       n."userId" = $userId::bigint
       AND n."archivedAt" IS NULL
       AND (n."expiresAt" IS NULL OR n."expiresAt" > $now::timestamptz)
       AND (
         NOT EXISTS (SELECT 1 FROM "noteProjects" AS named WHERE named."noteId" = n."id")
         OR EXISTS (
           SELECT 1 FROM "noteProjects" AS named
            WHERE named."noteId" = n."id" AND named."projectId" = $projectId::bigint
         )
       )
       AND ($trigger::text IS NULL OR n."trigger" = $trigger::text)
       AND (
         n."agentId" = ${agentColumn}
         OR n."share" = 'all'
         OR (
           n."share" = 'role'
           AND EXISTS (
             SELECT 1 FROM "noteRoles" AS link
               JOIN "agentRoles" AS held
                 ON held."roleId" = link."roleId" AND held."agentId" = ${agentColumn}
              WHERE link."noteId" = n."id"
           )
         )
       )`;

const AUDIENCE_SQL = `
  SELECT n.* FROM "notes" AS n
   WHERE ${audienceRule('$agentId::bigint')}
   ORDER BY n."id"`;

const AUDIENCE_OF_AGENTS_SQL = `
  SELECT asked."agentId" AS "audienceAgentId", n."id" AS "noteId"
    FROM unnest($agentIds::bigint[]) AS asked("agentId")
    JOIN "notes" AS n ON ${audienceRule('asked."agentId"')}
   ORDER BY n."id"`;

/*
 * The notes in the scope's audience, oldest first, optionally only one trigger. `now` is the time
 * expiry is judged at (the clock, unless a test gives one). One query: O(n) time and memory in the
 * user's notes that match, with the audience test per row served by the noteRoles and agentRoles
 * keys.
 */
export const findAudienceNotes = async (
  scope: AudienceScope,
  options: { now?: Date; trigger?: NoteTrigger } = {},
): Promise<NoteResult<Array<NoteAttributes>>> =>
  attempt(async () => {
    const rows = await sequelize.query(AUDIENCE_SQL, {
      type: QueryTypes.SELECT,
      model: Note,
      mapToModel: true,
      bind: {
        userId: scope.userId,
        agentId: scope.agentId,
        projectId: scope.projectId,
        now: options.now ?? new Date(),
        trigger: options.trigger ?? null,
      },
    });
    return rows.map((row) => row.get({ plain: true }));
  });

export const findAudienceNotesForAgents = async (
  scope: { userId: number; agentIds: Array<number>; projectId: number | null },
  options: { now?: Date; trigger?: NoteTrigger } = {},
): Promise<NoteResult<Map<number, Array<NoteAttributes>>>> =>
  attempt(async () => {
    const audience = await sequelize.query<{ audienceAgentId: number; noteId: number }>(
      AUDIENCE_OF_AGENTS_SQL,
      {
        type: QueryTypes.SELECT,
        bind: {
          userId: scope.userId,
          agentIds: scope.agentIds,
          projectId: scope.projectId,
          now: options.now ?? new Date(),
          trigger: options.trigger ?? null,
        },
      },
    );
    const noteIds = [...new Set(audience.map(({ noteId }) => noteId))];
    const rows =
      noteIds.length === 0
        ? []
        : await sequelize.query(
            `SELECT n.* FROM "notes" AS n WHERE n."id" = ANY($noteIds::bigint[]) ORDER BY n."id"`,
            {
              type: QueryTypes.SELECT,
              model: Note,
              mapToModel: true,
              bind: { noteIds },
            },
          );
    const noteOf = new Map(rows.map((row) => [row.id, row.get({ plain: true })]));
    const notesOf = new Map<number, Array<NoteAttributes>>(scope.agentIds.map((id) => [id, []]));
    for (const { audienceAgentId, noteId } of audience) {
      const note = noteOf.get(noteId);
      if (note !== undefined) notesOf.get(audienceAgentId)?.push(note);
    }
    return notesOf;
  });
