import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, artifactId: '', frameId: '', shareId: '', publicShareId: '' };

const LINK_ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const PUBLIC_LINK_ID = 'BBBBBBBBBBBBBBBBBBBBBB';

const insertExternalMark = async (
  q: Queries,
  fields: {
    number: number;
    email: string | null;
    shareId: string | null;
    submission: string | null;
  },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId",
       "source", "authorEmail", "shareId", "submissionId")
     VALUES ($1, $2, $3, 1, '{"type":"pin","points":[{"x":1,"y":1}]}', $6,
       'external', $4, $5, $7)`,
    [
      fixture.artifactId,
      fixture.user,
      fields.number,
      fields.email,
      fields.shareId,
      fixture.frameId,
      fields.submission,
    ],
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'share-marks-owner');
    fixture.artifactId = crypto.randomUUID();
    fixture.frameId = crypto.randomUUID();
    fixture.shareId = crypto.randomUUID();
    fixture.publicShareId = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, 't', 1)`,
      [fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactVersions" ("artifactId", "version", "userId") VALUES ($1, 1, $2)`,
      [fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactShares" ("id", "linkId", "artifactId", "userId", "access", "emails")
       VALUES ($1, $2, $3, $4, 'email', '{a@b.co}'), ($5, $6, $3, $4, 'public', '{}')`,
      [
        fixture.shareId,
        LINK_ID,
        fixture.artifactId,
        fixture.user,
        fixture.publicShareId,
        PUBLIC_LINK_ID,
      ],
    );
    await db.rows(
      `INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "width", "position")
       VALUES ($1, $2, $3, 800, 0)`,
      [fixture.frameId, fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactFrameRevisions" ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
       VALUES ($1, 1, $2, $3, 'Page', 'html', '<p>x</p>')`,
      [fixture.frameId, fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId")
       VALUES ($1, $2, 1, 1, '{"type":"pin","points":[{"x":1,"y":1}]}', $3)`,
      [fixture.artifactId, fixture.user, fixture.frameId],
    );
  },

  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactMarks" WHERE "source" = 'owner'
           AND "authorEmail" IS NULL AND "number" = 1 AND "artifactId" = $1`,
        [fixture.artifactId],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactShares" WHERE "marks" = 'hidden' AND "artifactId" = $1`,
        [fixture.artifactId],
      ),
    ).toBe(2);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "artifactShares" SET "marks" = 'write' WHERE "id" = $1`, [
          fixture.publicShareId,
        ]),
      ).toBe('artifactShares_marksWrite_check');
      expect(
        await q.refusal(`UPDATE "artifactShares" SET "marks" = 'edit' WHERE "id" = $1`, [
          fixture.shareId,
        ]),
      ).toBe('artifactShares_marks_check');
      expect(
        await q.refusal(`UPDATE "artifactShares" SET "marks" = 'write' WHERE "id" = $1`, [
          fixture.shareId,
        ]),
      ).toBeNull();
      expect(
        await insertExternalMark(q, {
          number: 2,
          email: 'a@b.co',
          shareId: fixture.shareId,
          submission: 's1',
        }),
      ).toBeNull();
      expect(
        await insertExternalMark(q, {
          number: 3,
          email: 'a@b.co',
          shareId: fixture.shareId,
          submission: 's1',
        }),
      ).toBe('artifactMarks_submission_key');
      expect(
        await insertExternalMark(q, {
          number: 4,
          email: null,
          shareId: fixture.shareId,
          submission: 's2',
        }),
      ).toBe('artifactMarks_source_check');
      expect(
        await insertExternalMark(q, {
          number: 5,
          email: 'a@b.co',
          shareId: null,
          submission: 's3',
        }),
      ).toBe('artifactMarks_source_check');
    });
  },

  beforeDown: async (db) => {
    await db.rows(
      `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId",
         "source", "authorEmail", "shareId", "submissionId")
       VALUES ($1, $2, 9, 1, '{"type":"pin","points":[{"x":1,"y":1}]}', $4,
         'external', 'a@b.co', $3, 'kept-until-down')`,
      [fixture.artifactId, fixture.user, fixture.shareId, fixture.frameId],
    );
  },

  afterDown: async (db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifactMarks" WHERE "artifactId" = $1`, [
        fixture.artifactId,
      ]),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactMarks" WHERE "number" = 1 AND "artifactId" = $1`,
        [fixture.artifactId],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" IN ('artifactMarks', 'artifactShares')
            AND "column_name" IN ('source', 'authorEmail', 'shareId', 'submissionId', 'marks', 'lastIntakeError')`,
      ),
    ).toBe(0);
  },
};

export default step;
