import { expect } from 'bun:test';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, project: 0, otherProject: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'project-pins');
    fixture.project = await newProject(db, fixture.user, 'Before pins');
    fixture.otherProject = await newProject(db, fixture.user, 'Also before pins');
  },

  afterUp: async (db) => {
    expect(
      (await db.one(`SELECT "pinPosition" FROM "projects" WHERE "id" = $1`, [fixture.project]))[
        'pinPosition'
      ],
    ).toBeNull();
    await db.probe(async (queries) => {
      expect(
        await queries.refusal(`UPDATE "projects" SET "pinPosition" = -1 WHERE "id" = $1`, [
          fixture.project,
        ]),
      ).toBe('projects_pinPosition_check');
      expect(
        await queries.refusal(`UPDATE "projects" SET "pinPosition" = 0 WHERE "id" = $1`, [
          fixture.project,
        ]),
      ).toBeNull();
      expect(
        await queries.refusal(`UPDATE "projects" SET "pinPosition" = 0 WHERE "id" = $1`, [
          fixture.otherProject,
        ]),
      ).toBe('projects_userId_pinPosition_key');
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE "table_name" = 'projects' AND "column_name" = 'pinPosition'`,
      ),
    ).toBe(0);
  },
};

export default step;
