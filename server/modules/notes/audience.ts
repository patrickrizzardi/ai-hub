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
 *  - it is global (projectId null) or belongs to the session's project: a session with no
 *    project sees global notes only, and no project's note ever reaches another project's session;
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

// Bound as parameters, never spliced in. The casts type a null, which Postgres cannot infer.
const AUDIENCE_SQL = `
  SELECT n.* FROM "notes" AS n
   WHERE n."userId" = $userId::bigint
     AND n."archivedAt" IS NULL
     AND (n."expiresAt" IS NULL OR n."expiresAt" > $now::timestamptz)
     AND (n."projectId" IS NULL OR n."projectId" = $projectId::bigint)
     AND ($trigger::text IS NULL OR n."trigger" = $trigger::text)
     AND (
       n."agentId" = $agentId::bigint
       OR n."share" = 'all'
       OR (
         n."share" = 'role'
         AND EXISTS (
           SELECT 1 FROM "noteRoles" AS link
             JOIN "agentRoles" AS held
               ON held."roleId" = link."roleId" AND held."agentId" = $agentId::bigint
            WHERE link."noteId" = n."id"
         )
       )
     )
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
