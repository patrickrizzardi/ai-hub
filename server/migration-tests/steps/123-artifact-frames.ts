import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 123 (artifactFrames, artifactFrameRevisions; boards become artifacts), over a user with
 * a project, an agent and a session, and a second user. High tier (migration; data integrity): the
 * hub's artifacts keep their content, versions and marks, and the boards become artifacts.
 *
 * The seed is what the hub held after 122: three artifacts (A: html with two versions and a mark on
 * its second; B: markdown with one version and a mark; C: html with two versions), a board holding
 * C at x 900 and B at x 100 with a width of 200 (under the new 320 minimum), and an empty board
 * (it gets one markdown frame, "(empty board)", labelled with its title).
 * The up gives each artifact one frame with a revision per version; turns each board into an
 * artifact with the board's id (frames ordered by x, each holding its member's latest version),
 * archives B and C, and drops the two board tables.
 *
 * rowLoss: the two board frames and the two boards, which became frames and artifacts. The columns
 * artifacts.kind and artifactVersions.content move to the frames' revisions.
 */

const fixture = {
  user: 0,
  other: 0,
  agent: 0,
  session: '',
  project: 0,
  artifactA: '',
  artifactB: '',
  artifactC: '',
  board: '',
  emptyBoard: '',
};

const SHAPE = JSON.stringify({ type: 'pin', points: [{ x: 1, y: 2 }] });

const seedArtifact = async (
  db: Db,
  fields: { title: string; kind: string; versions: Array<string> },
): Promise<string> => {
  const id = crypto.randomUUID();
  const { user, project, session, agent } = fixture;
  await db.rows(
    `INSERT INTO "artifacts" ("id", "userId", "projectId", "title", "kind", "createdBySessionId",
       "createdByAgentId", "latestVersion")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, user, project, fields.title, fields.kind, session, agent, fields.versions.length],
  );
  for (const [index, content] of fields.versions.entries()) {
    await db.rows(
      `INSERT INTO "artifactVersions" ("artifactId", "version", "userId", "content", "sessionId", "agentId")
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, index + 1, user, content, session, agent],
    );
  }
  return id;
};

const seedMark = async (db: Db, artifactId: string, version: number): Promise<void> => {
  await db.rows(
    `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "comment")
     VALUES ($1, $2, 1, $3, $4, 'fix this')`,
    [artifactId, fixture.user, version, SHAPE],
  );
};

const seedBoard = async (db: Db, title: string): Promise<string> => {
  const id = crypto.randomUUID();
  await db.rows(
    `INSERT INTO "artifactBoards" ("id", "userId", "projectId", "title", "createdBySessionId",
       "createdByAgentId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, now() - interval '2 days', now() - interval '1 day')`,
    [id, fixture.user, fixture.project, title, fixture.session, fixture.agent],
  );
  return id;
};

const frameOnBoard = async (
  db: Db,
  artifactId: string,
  x: number,
  width: number,
): Promise<void> => {
  await db.rows(
    `INSERT INTO "artifactBoardFrames" ("boardId", "artifactId", "userId", "x", "y", "width", "height")
     VALUES ($1, $2, $3, $4, 40, $5, 800)`,
    [fixture.board, artifactId, fixture.user, x, width],
  );
};

const framesOf = async (q: Queries, artifactId: string): Promise<Array<Record<string, unknown>>> =>
  q.rows(
    `SELECT f."id", f."x", f."y", f."width", f."position", r."label", r."kind", r."content"
       FROM "artifactFrames" f
       JOIN "artifactFrameRevisions" r ON r."frameId" = f."id" AND r."version" = 1
      WHERE f."artifactId" = $1 ORDER BY f."position"`,
    [artifactId],
  );

const step: Step = {
  rowLoss: {
    artifactBoardFrames: {
      rows: 2,
      reason: 'each board frame became a frame of its board artifact',
    },
    artifactBoards: { rows: 2, reason: 'each board became an artifact with the same id' },
  },
  declares: {
    tables: {
      artifactBoardFrames: 'a board is an artifact now; its frames are artifactFrames',
      artifactBoards: 'a board is an artifact now, with the same id',
    },
    columns: {
      'artifacts.kind': 'each frame has its own kind, in artifactFrameRevisions',
      'artifactVersions.content': 'the content of each version is in artifactFrameRevisions',
    },
    constraints: {
      'artifacts.artifacts_kind_check': 'goes with artifacts.kind',
      'artifactVersions.artifactVersions_content_check': 'goes with artifactVersions.content',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'frames');
    fixture.other = await newUser(db, 'frames other');
    fixture.project = await newProject(db, fixture.user);
    fixture.agent = await newAgent(db, fixture.user);
    const account = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.artifactA = await seedArtifact(db, {
      title: 'Pricing',
      kind: 'html',
      versions: ['<h1>A one</h1>', '<h1>A two</h1>'],
    });
    fixture.artifactB = await seedArtifact(db, {
      title: 'Variant B',
      kind: 'markdown',
      versions: ['# B'],
    });
    fixture.artifactC = await seedArtifact(db, {
      title: 'Variant C',
      kind: 'html',
      versions: ['<h1>C one</h1>', '<h1>C two</h1>'],
    });
    await seedMark(db, fixture.artifactA, 2);
    await seedMark(db, fixture.artifactB, 1);
    fixture.board = await seedBoard(db, 'Compare');
    fixture.emptyBoard = await seedBoard(db, 'Empty board');
    await frameOnBoard(db, fixture.artifactC, 900, 1280);
    await frameOnBoard(db, fixture.artifactB, 100, 200);
  },

  // Bug caught: an artifact losing a version's content, its kind, or its marks' frame in the move; a
  // board not becoming an artifact under its own id, with its frames out of x order, with a member's
  // older version, or a width under 320; a member merged into the board's artifact or left in the
  // list; a frame narrower than 320 or with a NaN position; two frames in one place; a revision for
  // a version that does not exist, a removal that holds content, a live revision with none; a mark
  // naming another artifact's frame; keys crossing users.
  afterUp: async (db) => {
    const { user, other, artifactA, artifactB, artifactC, board, emptyBoard } = fixture;

    const [frameA] = await framesOf(db, artifactA);
    expect(frameA).toMatchObject({ x: 0, y: 0, width: 1280, position: 0, label: 'Pricing' });
    expect(frameA?.['kind']).toBe('html');
    expect(
      await db.rows(
        `SELECT "version", "kind", "content", "removed" FROM "artifactFrameRevisions"
          WHERE "frameId" = $1 ORDER BY "version"`,
        [frameA?.['id']],
      ),
    ).toEqual([
      { version: 1, kind: 'html', content: '<h1>A one</h1>', removed: false },
      { version: 2, kind: 'html', content: '<h1>A two</h1>', removed: false },
    ]);
    expect(
      await db.rows(`SELECT "frameId" FROM "artifactMarks" WHERE "artifactId" = $1`, [artifactA]),
    ).toEqual([{ frameId: frameA?.['id'] }]);

    // the board is an artifact with its own id: version 1, the board's data, two frames by x
    expect(
      await db.one(
        `SELECT "title", "latestVersion", "archivedAt" IS NULL AS "live", "projectId",
                "createdBySessionId", "createdByAgentId", "createdAt" < now() - interval '1 day' AS "old"
           FROM "artifacts" WHERE "id" = $1`,
        [board],
      ),
    ).toEqual({
      title: 'Compare',
      latestVersion: 1,
      live: true,
      projectId: fixture.project,
      createdBySessionId: fixture.session,
      createdByAgentId: fixture.agent,
      old: true,
    });
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactVersions" WHERE "artifactId" = $1 AND "version" = 1`,
        [board],
      ),
    ).toBe(1);
    const boardFrames = await framesOf(db, board);
    expect(boardFrames.map((frame) => frame['label'])).toEqual(['Variant B', 'Variant C']);
    expect(boardFrames.map((frame) => frame['position'])).toEqual([0, 1]);
    expect(boardFrames.map((frame) => frame['x'])).toEqual([100, 900]);
    expect(boardFrames.map((frame) => frame['y'])).toEqual([40, 40]);
    expect(boardFrames.map((frame) => frame['width'])).toEqual([320, 1280]);
    expect(boardFrames.map((frame) => frame['kind'])).toEqual(['markdown', 'html']);
    expect(boardFrames.map((frame) => frame['content'])).toEqual(['# B', '<h1>C two</h1>']);
    // an empty board gets one markdown frame labelled with its title
    expect(await framesOf(db, emptyBoard)).toMatchObject([
      {
        x: 0,
        y: 0,
        width: 1280,
        position: 0,
        label: 'Empty board',
        kind: 'markdown',
        content: '(empty board)',
      },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactVersions" WHERE "artifactId" = $1`,
        [emptyBoard],
      ),
    ).toBe(1);

    // the members are archived, not merged: they keep their frame, versions and marks
    expect(
      await db.rows(
        `SELECT "id", "archivedAt" IS NOT NULL AS "archived" FROM "artifacts"
          WHERE "id" IN ($1, $2, $3) ORDER BY "title"`,
        [artifactA, artifactB, artifactC],
      ),
    ).toEqual([
      { id: artifactA, archived: false },
      { id: artifactB, archived: true },
      { id: artifactC, archived: true },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactFrameRevisions" WHERE "artifactId" = $1`,
        [artifactC],
      ),
    ).toBe(2);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifactMarks" WHERE "artifactId" = $1`, [
        artifactB,
      ]),
    ).toBe(1);

    await db.probe(async (q) => {
      const frame = async (fields: Record<string, unknown>): Promise<string | null> => {
        const row: Record<string, unknown> = {
          artifactId: artifactA,
          userId: user,
          x: 5,
          y: 5,
          width: 400,
          position: 7,
          ...fields,
        };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifactFrames" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await frame({ width: 319 })).toBe('artifactFrames_width_check');
      expect(await frame({ width: 10001 })).toBe('artifactFrames_width_check');
      expect(await frame({ x: 'NaN' })).toBe('artifactFrames_x_check');
      expect(await frame({ y: 'Infinity' })).toBe('artifactFrames_y_check');
      expect(await frame({ position: -1 })).toBe('artifactFrames_position_check');
      expect(await frame({ position: 0 })).toBe('artifactFrames_position_key');
      expect(await frame({ userId: other })).toBe('artifactFrames_artifact_fkey');
      expect(await frame({ x: -1e9, width: 320 })).toBeNull();

      const frameId = String(frameA?.['id']);
      const revision = async (fields: Record<string, unknown>): Promise<string | null> => {
        const row: Record<string, unknown> = {
          frameId,
          version: 3,
          artifactId: artifactA,
          userId: user,
          label: 'Pricing',
          kind: 'html',
          content: 'x',
          removed: false,
          ...fields,
        };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifactFrameRevisions" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      // version 3 does not exist yet: a revision names a version of its own artifact
      expect(await revision({})).toBe('artifactFrameRevisions_version_fkey');
      await q.rows(
        `INSERT INTO "artifactVersions" ("artifactId", "version", "userId") VALUES ($1, 3, $2)`,
        [artifactA, user],
      );
      expect(await revision({ version: 2 })).toBe('artifactFrameRevisions_pkey');
      expect(await revision({ label: '' })).toBe('artifactFrameRevisions_label_check');
      expect(await revision({ label: 'x'.repeat(201) })).toBe('artifactFrameRevisions_label_check');
      expect(await revision({ kind: 'pdf' })).toBe('artifactFrameRevisions_kind_check');
      expect(await revision({ content: 'x'.repeat(2_097_153) })).toBe(
        'artifactFrameRevisions_content_check',
      );
      expect(await revision({ removed: true })).toBe('artifactFrameRevisions_removed_check');
      expect(await revision({ kind: null, content: null })).toBe(
        'artifactFrameRevisions_removed_check',
      );
      expect(await revision({ userId: other })).toBe('artifactFrameRevisions_user_fkey');
      expect(await revision({ removed: true, kind: null, content: null })).toBeNull();
      expect(await revision({ frameId: boardFrames[0]?.['id'] })).toBe(
        'artifactFrameRevisions_frame_fkey',
      );
    });

    await db.probe(async (q) => {
      const mark = async (frameId: unknown): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId")
           VALUES ($1, $2, 9, 1, $3, $4)`,
          [artifactA, user, SHAPE, frameId],
        );
      expect(await mark(boardFrames[0]?.['id'])).toBe('artifactMarks_frame_fkey');
      expect(await mark(null)).toBe(
        'null value in column "frameId" of relation "artifactMarks" violates not-null constraint',
      );
      expect(await mark(frameA?.['id'])).toBeNull();
      // deleting an artifact takes its frames, revisions and marks
      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [artifactA]);
      expect(
        await q.count(
          `SELECT (SELECT count(*) FROM "artifactFrames" WHERE "artifactId" = $1)
                + (SELECT count(*) FROM "artifactFrameRevisions" WHERE "artifactId" = $1)
                + (SELECT count(*) FROM "artifactMarks" WHERE "artifactId" = $1) AS "n"`,
          [artifactA],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves a frame table or column behind, brings the board tables back
  // with rows, or loses a version's content or an artifact's kind (taken from its first frame).
  afterDown: async (db) => {
    const { artifactA, artifactB, artifactC, board } = fixture;
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('artifactFrames', 'artifactFrameRevisions')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE ("table_name" = 'artifactMarks' AND "column_name" = 'frameId')
             OR ("table_name" = 'artifacts' AND "column_name" = 'archivedAt')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT (SELECT count(*) FROM "artifactBoards") + (SELECT count(*) FROM "artifactBoardFrames") AS "n"`,
      ),
    ).toBe(0);
    expect(
      await db.rows(
        `SELECT "artifactId", "version", "content" FROM "artifactVersions"
          WHERE "artifactId" IN ($1, $2, $3) ORDER BY "content"`,
        [artifactA, artifactB, artifactC],
      ),
    ).toEqual([
      { artifactId: artifactB, version: 1, content: '# B' },
      { artifactId: artifactA, version: 1, content: '<h1>A one</h1>' },
      { artifactId: artifactA, version: 2, content: '<h1>A two</h1>' },
      { artifactId: artifactC, version: 1, content: '<h1>C one</h1>' },
      { artifactId: artifactC, version: 2, content: '<h1>C two</h1>' },
    ]);
    expect(
      await db.rows(
        `SELECT "id", "kind" FROM "artifacts" WHERE "id" IN ($1, $2, $3, $4) ORDER BY "kind", "title"`,
        [artifactA, artifactB, artifactC, board],
      ),
    ).toEqual([
      { id: artifactA, kind: 'html' },
      { id: artifactC, kind: 'html' },
      { id: board, kind: 'markdown' },
      { id: artifactB, kind: 'markdown' },
    ]);
  },
};

export default step;
