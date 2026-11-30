import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 139 (notes.lastEditedBy*, notes.archivedBy*, notes.archiveReason, taskEvents.blockedBy),
 * over a live note, an archived note and a card with a move into blocked, all from before it. High
 * tier (migration; the new columns are the record of who archived a note and why). A pure add: no
 * row is lost or rewritten, so the step declares nothing. What matters is that old rows read as
 * unrecorded (null, never a guessed editor or reason), that the checks keep the record consistent,
 * and that the down drops the columns and keeps every note and event.
 */

const fixture = { user: 0, agent: 0, live: 0, archived: 0, event: 0 };

const NEW_COLUMNS = [
  'lastEditedByKind',
  'lastEditedByAgentId',
  'archivedByKind',
  'archivedByAgentId',
  'archiveReason',
];

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    const noteSql = `INSERT INTO "notes" ("userId", "agentId", "title", "readWhen", "body", "trigger", "archivedAt")
                     VALUES ($1, $2, $3, 'Read when testing', 'Body', 'RELEVANCE', $4)`;
    fixture.live = await db.id(noteSql, [fixture.user, fixture.agent, 'Live', null]);
    fixture.archived = await db.id(noteSql, [fixture.user, fixture.agent, 'Archived', new Date()]);
    const card = await db.id(
      `INSERT INTO "tasks" ("userId", "title", "status", "blockedBy", "blockedReason")
       VALUES ($1, 'Blocked card', 'blocked', 'patrick', 'waiting')`,
      [fixture.user],
    );
    fixture.event = await db.id(
      `INSERT INTO "taskEvents" ("taskId", "userId", "fromStatus", "toStatus", "actorKind", "note")
       VALUES ($1, $2, 'inProgress', 'blocked', 'agent', 'waiting')`,
      [card, fixture.user],
    );
  },

  // Bug caught: an up that guesses an editor, archiver, reason or blockedBy for rows written before
  // it, so the owner reads a made-up audit trail as true.
  afterUp: async (db) => {
    for (const id of [fixture.live, fixture.archived]) {
      expect(
        await db.rows(
          `SELECT "lastEditedByKind", "lastEditedByAgentId", "archivedByKind", "archivedByAgentId", "archiveReason"
             FROM "notes" WHERE "id" = $1`,
          [id],
        ),
      ).toEqual([
        {
          lastEditedByKind: null,
          lastEditedByAgentId: null,
          archivedByKind: null,
          archivedByAgentId: null,
          archiveReason: null,
        },
      ]);
    }
    expect(
      await db.rows(`SELECT "blockedBy" FROM "taskEvents" WHERE "id" = $1`, [fixture.event]),
    ).toEqual([{ blockedBy: null }]);

    // Bug caught: a record the database lets drift (an archive record on a live note, a reason past
    // 500 characters or empty, an agent id on an owner's edit, a blockedBy on a line that is not a
    // move into blocked or names nobody the board knows).
    await db.probe(async (q) => {
      const live = fixture.live;
      const refusal = async (set: string, bind: Array<unknown> = []): Promise<string | null> =>
        q.refusal(`UPDATE "notes" SET ${set} WHERE "id" = ${live}`, bind);
      expect(await refusal(`"archiveReason" = 'why'`)).toBe('notes_archiveRecord_check');
      expect(await refusal(`"archivedByKind" = 'owner'`)).toBe('notes_archiveRecord_check');
      expect(await refusal(`"lastEditedByKind" = 'hub'`)).toBe('notes_lastEditedByKind_check');
      expect(
        await refusal(`"lastEditedByKind" = 'owner', "lastEditedByAgentId" = ${fixture.agent}`),
      ).toBe('notes_lastEditedByAgent_check');
      expect(
        await refusal(`"lastEditedByKind" = 'agent', "lastEditedByAgentId" = ${fixture.agent}`),
      ).toBeNull();
      const archived = `"archivedAt" = now(), "archivedByKind" = 'agent', "archivedByAgentId" = ${fixture.agent}`;
      expect(await refusal(`${archived}, "archiveReason" = ''`)).toBe('notes_archiveReason_check');
      expect(await refusal(`${archived}, "archiveReason" = $1`, ['x'.repeat(501)])).toBe(
        'notes_archiveReason_check',
      );
      expect(await refusal(`${archived}, "archiveReason" = $1`, ['x'.repeat(500)])).toBeNull();
      expect(await refusal(`"archivedAt" = NULL`)).toBe('notes_archiveRecord_check');
      expect(
        await q.refusal(`UPDATE "taskEvents" SET "blockedBy" = 'patrick' WHERE "id" = $1`, [
          fixture.event,
        ]),
      ).toBeNull();
      expect(
        await q.refusal(`UPDATE "taskEvents" SET "blockedBy" = 'nobody' WHERE "id" = $1`, [
          fixture.event,
        ]),
      ).toBe('taskEvents_blockedBy_check');
      expect(
        await q.refusal(
          `UPDATE "taskEvents" SET "blockedBy" = 'lead', "toStatus" = 'done' WHERE "id" = $1`,
          [fixture.event],
        ),
      ).toBe('taskEvents_blockedBy_check');
    });
  },

  // Bug caught: a rollback that loses a note or an event, or leaves a column behind for the code
  // before 139 to trip on.
  afterDown: async (db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "notes" WHERE "id" = ANY($1)`, [
        [fixture.live, fixture.archived],
      ]),
    ).toBe(2);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "taskEvents" WHERE "id" = $1`, [
        fixture.event,
      ]),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE (table_name = 'notes' AND column_name = ANY($1))
             OR (table_name = 'taskEvents' AND column_name = 'blockedBy')`,
        [NEW_COLUMNS],
      ),
    ).toBe(0);
  },
};

export default step;
