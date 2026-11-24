import { expect } from 'bun:test';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 124 (artifactFrames loses x and y), over one artifact with two frames. High tier
 * (migration; data integrity): width, position and every frame row survive the up, and the down
 * brings the columns back NOT NULL with their checks, holding 0.
 */

const fixture = { user: 0, artifact: '' };

const step: Step = {
  declares: {
    columns: {
      'artifactFrames.x': 'the canvas is gone; nothing reads a frame position',
      'artifactFrames.y': 'the canvas is gone; nothing reads a frame position',
    },
    constraints: {
      'artifactFrames.artifactFrames_x_check': 'goes with artifactFrames.x',
      'artifactFrames.artifactFrames_y_check': 'goes with artifactFrames.y',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'frame-layout');
    const project = await newProject(db, fixture.user, 'Layout');
    const agent = await newAgent(db, fixture.user, 'Coder');
    const account = await newAccount(db, fixture.user);
    const session = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.artifact = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "projectId", "title", "createdBySessionId",
         "createdByAgentId", "latestVersion")
       VALUES ($1, $2, $3, 'Layout', $4, $5, 1)`,
      [fixture.artifact, fixture.user, project, session, agent],
    );
    await db.rows(
      `INSERT INTO "artifactFrames" ("artifactId", "userId", "x", "y", "width", "position")
       VALUES ($1, $2, 40, -12.5, 640, 0), ($1, $2, 900, 300, 1280, 1)`,
      [fixture.artifact, fixture.user],
    );
  },

  // Bug caught: an up that drops width or position with the columns, or loses a frame.
  afterUp: async (db) => {
    expect(
      await db.rows(
        `SELECT "width", "position" FROM "artifactFrames" WHERE "artifactId" = $1 ORDER BY "position"`,
        [fixture.artifact],
      ),
    ).toEqual([
      { width: 640, position: 0 },
      { width: 1280, position: 1 },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'artifactFrames' AND "column_name" IN ('x', 'y')`,
      ),
    ).toBe(0);
  },

  // Bug caught: a down that leaves the columns nullable, unchecked or holding something but 0, or
  // loses width or position.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT "x", "y", "width", "position" FROM "artifactFrames" WHERE "artifactId" = $1
          ORDER BY "position"`,
        [fixture.artifact],
      ),
    ).toEqual([
      { x: 0, y: 0, width: 640, position: 0 },
      { x: 0, y: 0, width: 1280, position: 1 },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'artifactFrames' AND "column_name" IN ('x', 'y')
            AND "is_nullable" = 'NO' AND "column_default" IS NULL`,
      ),
    ).toBe(2);
    await db.probe(async (q) => {
      const frame = async (x: string): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "artifactFrames" ("artifactId", "userId", "x", "y", "width", "position")
           VALUES ($1, $2, $3, 0, 400, 9)`,
          [fixture.artifact, fixture.user, x],
        );
      expect(await frame('NaN')).toBe('artifactFrames_x_check');
    });
  },
};

export default step;
