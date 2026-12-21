import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newProject, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 174 (a note's projects move from notes.projectId into the noteProjects set), over a
 * global note, a note of one project and a note of another user's project from before it. High
 * tier (migration; data integrity, and access to data: a note that lost its project here would
 * read as a global one and reach every project's sessions). The one-project note must keep its
 * project, the global one must stay global, a project's delete must take the notes that applied
 * to it alone and keep a set's other notes, and the down must narrow a set to its lowest project
 * and never widen a note to global.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  otherAgent: 0,
  firstProject: 0,
  secondProject: 0,
  otherProject: 0,
  globalNote: 0,
  oneProjectNote: 0,
  setNote: 0,
};

const insertNote = async (
  q: Queries,
  agentId: number,
  userId: number,
  title: string,
  projectId: number | null,
): Promise<number> =>
  q.id(
    `INSERT INTO "notes" ("userId", "agentId", "projectId", "title", "readWhen", "body", "trigger")
     VALUES ($1, $2, $3, $4, 'Read when testing', 'B', 'RELEVANCE')`,
    [userId, agentId, projectId, title],
  );

const insertNoteAfterUp = async (q: Queries, title: string): Promise<number> =>
  q.id(
    `INSERT INTO "notes" ("userId", "agentId", "title", "readWhen", "body", "trigger")
     VALUES ($1, $2, $3, 'Read when testing', 'B', 'RELEVANCE')`,
    [fixture.user, fixture.agent, title],
  );

const link = async (q: Queries, noteId: number, projectId: number): Promise<string | null> =>
  q.refusal(`INSERT INTO "noteProjects" ("noteId", "projectId", "userId") VALUES ($1, $2, $3)`, [
    noteId,
    projectId,
    fixture.user,
  ]);

const projectsOfNote = async (q: Queries, noteId: number): Promise<Array<number>> =>
  (
    await q.rows(
      `SELECT "projectId"::int AS "id" FROM "noteProjects" WHERE "noteId" = $1 ORDER BY 1`,
      [noteId],
    )
  ).map((row) => Number(row['id']));

const noteCount = async (q: Queries, ids: Array<number>): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "notes" WHERE "id" = ANY($1)`, [ids]);

const step: Step = {
  declares: {
    columns: { 'notes.projectId': 'moved into the noteProjects set' },
    constraints: { 'notes.notes_project_fkey': 'goes with the column; noteProjects has its own' },
    indexes: { 'notes.notes_projectId_idx': 'goes with the column; noteProjects has its own' },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'note-projects-owner');
    fixture.other = await newUser(db, 'note-projects-other');
    fixture.agent = await newAgent(db, fixture.user, 'Coder');
    fixture.otherAgent = await newAgent(db, fixture.other, 'Theirs');
    fixture.firstProject = await newProject(db, fixture.user, 'First');
    fixture.secondProject = await newProject(db, fixture.user, 'Second');
    fixture.otherProject = await newProject(db, fixture.other, 'Theirs');
    fixture.globalNote = await insertNote(db, fixture.agent, fixture.user, 'Global', null);
    fixture.oneProjectNote = await insertNote(
      db,
      fixture.agent,
      fixture.user,
      'One project',
      fixture.firstProject,
    );
    await insertNote(db, fixture.otherAgent, fixture.other, 'Theirs', fixture.otherProject);
  },

  // Bug caught: a one-project note that loses its project and reads as global, a global note that
  // gains one, a link to another user's project, and a project delete that leaves its own notes
  // behind as global ones or takes a note of several projects whose other project is still there.
  afterUp: async (db) => {
    expect(await projectsOfNote(db, fixture.oneProjectNote)).toEqual([fixture.firstProject]);
    expect(await projectsOfNote(db, fixture.globalNote)).toEqual([]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'notes' AND "column_name" = 'projectId'`,
      ),
    ).toBe(0);

    await db.probe(async (q) => {
      expect(await link(q, fixture.globalNote, fixture.otherProject)).toBe(
        'noteProjects_project_fkey',
      );
      const setNote = await insertNoteAfterUp(q, 'Set');
      expect(await link(q, setNote, fixture.firstProject)).toBeNull();
      expect(await link(q, setNote, fixture.secondProject)).toBeNull();
      expect(await link(q, setNote, fixture.secondProject)).toBe('noteProjects_pkey');

      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.firstProject]);
      expect(await noteCount(q, [fixture.oneProjectNote])).toBe(0);
      expect(await noteCount(q, [fixture.globalNote, setNote])).toBe(2);
      expect(await projectsOfNote(q, setNote)).toEqual([fixture.secondProject]);

      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.secondProject]);
      expect(await noteCount(q, [setNote])).toBe(0);
      expect(await noteCount(q, [fixture.globalNote])).toBe(1);
    });
  },

  beforeDown: async (db) => {
    fixture.setNote = await insertNoteAfterUp(db, 'Set across two');
    await link(db, fixture.setNote, fixture.secondProject);
    await link(db, fixture.setNote, fixture.firstProject);
  },

  // Bug caught: a rollback that widens a set note to global (it would reach every project), picks
  // a project the set did not name, or loses a one-project note's project; the table, trigger or
  // function left behind.
  afterDown: async (db) => {
    const projectOf = async (id: number): Promise<number | null> => {
      const [row] = await db.rows(`SELECT "projectId"::int AS "id" FROM "notes" WHERE "id" = $1`, [
        id,
      ]);
      return row === undefined || row['id'] === null ? null : Number(row['id']);
    };
    expect(await projectOf(fixture.globalNote)).toBeNull();
    expect(await projectOf(fixture.oneProjectNote)).toBe(fixture.firstProject);
    expect(await projectOf(fixture.setNote)).toBe(
      Math.min(fixture.firstProject, fixture.secondProject),
    );
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'noteProjects'`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "pg_proc"
          WHERE "proname" = 'delete_notes_of_deleted_project'`,
      ),
    ).toBe(0);
    await db.probe(async (q) => {
      expect(
        await q.refusal(
          `INSERT INTO "notes" ("userId", "agentId", "projectId", "title", "readWhen", "body", "trigger")
        VALUES ($1, $2, $3, 'x', 'R', 'B', 'ALWAYS')`,
          [fixture.user, fixture.agent, fixture.otherProject],
        ),
      ).toBe('notes_project_fkey');
    });
  },
};

export default step;
