import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 97 (notes, noteRoles, sessionNoteInjections, projectNoteBudgets, hubSettings.
 * noteBudgetTokens), over a user with an agent, a project, a role and a session, and a second user
 * with the same. High tier (migration; the keys are what keep one user's note from reaching
 * another's agent, project, role or session). A pure add: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  otherAgent: 0,
  project: 0,
  otherProject: 0,
  role: 0,
  otherRole: 0,
  session: '',
  otherSession: '',
};

const newRole = async (q: Queries, userId: number, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "roles" ("userId", "name", "createdAt", "updatedAt") VALUES ($1, $2, now(), now())`,
    [userId, name],
  );

const insertNote = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    userId: fixture.user,
    agentId: fixture.agent,
    title: 'Deploy',
    readWhen: 'Applies when deploying',
    body: 'Run it twice.',
    trigger: 'RELEVANCE',
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "notes" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const noteOf = async (q: Queries, userId = fixture.user): Promise<number> =>
  q.id(
    `INSERT INTO "notes" ("userId", "agentId", "title", "readWhen", "body", "trigger")
     VALUES ($1, $2, 'T', 'R', 'B', 'ALWAYS')`,
    [userId, userId === fixture.user ? fixture.agent : fixture.otherAgent],
  );

const newTables = async (db: Queries): Promise<number> =>
  db.count(
    `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
      WHERE "table_name" IN ('notes', 'noteRoles', 'sessionNoteInjections', 'projectNoteBudgets')`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.agent = await newAgent(db, fixture.user, 'Coder');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.project = await newProject(db, fixture.user, 'Shop');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
    fixture.role = await newRole(db, fixture.user, 'QA');
    fixture.otherRole = await newRole(db, fixture.other, 'QA');
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    fixture.otherSession = await newSession(db, {
      accountId: await newAccount(db, fixture.other),
      userId: fixture.other,
    });
  },

  // Bug caught (data integrity): a note, link or injection that names another user's agent,
  // project, role, session or note; a share, trigger or length outside its set; a project's
  // deleted rows left behind; an edit that leaves a token count measured on the old text; a
  // hubSettings row that is not left with the budget null (the environment or default applies).
  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(await insertNote(q)).toBeNull();
      expect(await insertNote(q, { agentId: fixture.otherAgent })).toBe('notes_agent_fkey');
      expect(await insertNote(q, { projectId: fixture.otherProject })).toBe('notes_project_fkey');
      expect(await insertNote(q, { share: 'team' })).toBe('notes_share_check');
      expect(await insertNote(q, { trigger: 'GLOB' })).toBe('notes_trigger_check');
      expect(await insertNote(q, { title: '' })).toBe('notes_title_check');
      expect(await insertNote(q, { title: 'x'.repeat(81) })).toBe('notes_title_check');
      expect(await insertNote(q, { readWhen: 'x'.repeat(301) })).toBe('notes_readWhen_check');
      expect(await insertNote(q, { version: 0 })).toBe('notes_version_check');
    });

    await db.probe(async (q) => {
      const note = await noteOf(q);
      const link = `INSERT INTO "noteRoles" ("noteId", "roleId", "userId") VALUES ($1, $2, $3)`;
      expect(await q.refusal(link, [note, fixture.otherRole, fixture.user])).toBe(
        'noteRoles_role_fkey',
      );
      expect(await q.refusal(link, [note, fixture.role, fixture.user])).toBeNull();
      const sent = `INSERT INTO "sessionNoteInjections" ("sessionId", "noteId", "userId")
                    VALUES ($1, $2, $3)`;
      expect(await q.refusal(sent, [fixture.otherSession, note, fixture.user])).toBe(
        'sessionNoteInjections_session_fkey',
      );
      expect(await q.refusal(sent, [fixture.session, note, fixture.user])).toBeNull();
      expect(await q.refusal(sent, [fixture.session, note, fixture.user])).toBe(
        'sessionNoteInjections_pkey',
      );
      const budget = `INSERT INTO "projectNoteBudgets" ("projectId", "userId", "tokens")
                      VALUES ($1, $2, $3)`;
      expect(await q.refusal(budget, [fixture.otherProject, fixture.user, 10])).toBe(
        'projectNoteBudgets_project_fkey',
      );
      expect(await q.refusal(budget, [fixture.project, fixture.user, -1])).toBe(
        'projectNoteBudgets_tokens_check',
      );
      expect(await q.refusal(budget, [fixture.project, fixture.user, 10])).toBeNull();

      // the count of a text goes null in the statement that edits it, the other count stays
      await q.rows(`UPDATE "notes" SET "headerTokens" = 5, "contentTokens" = 7 WHERE "id" = $1`, [
        note,
      ]);
      await q.rows(`UPDATE "notes" SET "body" = 'C' WHERE "id" = $1`, [note]);
      expect(
        await q.rows(`SELECT "headerTokens", "contentTokens" FROM "notes" WHERE "id" = $1`, [note]),
      ).toEqual([{ headerTokens: 5, contentTokens: null }]);
      await q.rows(`UPDATE "notes" SET "readWhen" = 'S', "contentTokens" = 7 WHERE "id" = $1`, [
        note,
      ]);
      expect(
        await q.rows(`SELECT "headerTokens", "contentTokens" FROM "notes" WHERE "id" = $1`, [note]),
      ).toEqual([{ headerTokens: null, contentTokens: 7 }]);

      // a project's delete takes its notes, their links and its budget with it
      const inProject = await insertNote(q, { projectId: fixture.project });
      expect(inProject).toBeNull();
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "notes" WHERE "projectId" = $1`, [
          fixture.project,
        ]),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "projectNoteBudgets" WHERE "projectId" = $1`,
          [fixture.project],
        ),
      ).toBe(0);
    });

    expect(await db.rows(`SELECT "noteBudgetTokens" FROM "hubSettings"`)).toEqual([
      { noteBudgetTokens: null },
    ]);
  },

  // Bug caught: a rollback that leaves a table, the column or the trigger function behind.
  afterDown: async (db) => {
    expect(await newTables(db)).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'hubSettings' AND "column_name" = 'noteBudgetTokens'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_proc" WHERE "proname" = 'reset_note_token_counts'`,
      ),
    ).toBe(0);
  },
};

export default step;
