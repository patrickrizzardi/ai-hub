import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  user: 0,
  artifactId: '',
  frameId: '',
  emailShareId: '',
  publicShareId: '',
  ownerMarkId: 0,
  emailMarkId: 0,
};

const PIN = '{"type":"pin","points":[{"x":1,"y":1}]}';
const GUEST_ID = 'browser-guest-id-0123456';

const insertMark = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  fields: { number: number; extra: string; values: Array<unknown> },
): Promise<number> =>
  db.id(
    `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "comment"${fields.extra === '' ? '' : `, ${fields.extra}`})
     VALUES ($1, $2, ${fields.number}, 1, '${PIN}', $3, 'text'${fields.values.length === 0 ? '' : `, ${fields.values.map((_, position) => `$${position + 4}`).join(', ')}`})`,
    [fixture.artifactId, fixture.user, fixture.frameId, ...fields.values],
  );

const step: Step = {
  declares: {
    constraints: {
      'artifactMarks.artifactMarks_source_check':
        'widened: an external mark has a verified email or a guest name and id, where it had an email only; every old row still passes',
      'artifactShares.artifactShares_marksWrite_check':
        'dropped: a public share may now take marks; every old row passed it',
    },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'guest-marks-owner');
    fixture.artifactId = crypto.randomUUID();
    fixture.frameId = crypto.randomUUID();
    fixture.emailShareId = crypto.randomUUID();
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
      `INSERT INTO "artifactShares" ("id", "linkId", "artifactId", "userId", "access", "emails", "marks")
       VALUES ($1, 'GGGGGGGGGGGGGGGGGGGGGG', $2, $3, 'email', '{a@b.co}', 'write')`,
      [fixture.emailShareId, fixture.artifactId, fixture.user],
    );
    fixture.ownerMarkId = await insertMark(db, { number: 1, extra: '', values: [] });
    fixture.emailMarkId = await insertMark(db, {
      number: 2,
      extra: `"source", "authorEmail", "shareId", "submissionId"`,
      values: ['external', 'a@b.co', fixture.emailShareId, 's-email'],
    });
  },

  afterUp: async (db) => {
    const survivors = await db.one(
      `SELECT count(*)::int AS "n", count("authorName")::int AS "names", count("guestId")::int AS "ids"
         FROM "artifactMarks" WHERE "artifactId" = $1`,
      [fixture.artifactId],
    );
    expect(survivors).toMatchObject({ n: 2, names: 0, ids: 0 });
    await db.probe(async (q) => {
      expect(
        await q.refusal(
          `INSERT INTO "artifactShares" ("id", "linkId", "artifactId", "userId", "access", "emails", "marks")
           VALUES ($1, 'PPPPPPPPPPPPPPPPPPPPPP', $2, $3, 'public', '{}', 'write')`,
          [fixture.publicShareId, fixture.artifactId, fixture.user],
        ),
      ).toBeNull();
      const guest = async (
        columns: string,
        values: Array<unknown>,
        submission: string,
      ): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "source", "shareId", "submissionId"${columns})
           VALUES ($1, $2, 9, 1, '${PIN}', $3, 'external', $4, '${submission}'${values.map((_, position) => `, $${position + 5}`).join('')})`,
          [fixture.artifactId, fixture.user, fixture.frameId, fixture.emailShareId, ...values],
        );
      expect(await guest(', "authorName", "guestId"', ['Ann', GUEST_ID], 's-1')).toBeNull();
      expect(await guest(', "authorName"', ['Ann'], 's-2')).toBe('artifactMarks_source_check');
      expect(await guest(', "guestId"', [GUEST_ID], 's-3')).toBe('artifactMarks_source_check');
      expect(await guest('', [], 's-4')).toBe('artifactMarks_source_check');
      expect(
        await guest(', "authorEmail", "authorName", "guestId"', ['a@b.co', 'Ann', GUEST_ID], 's-5'),
      ).toBe('artifactMarks_source_check');
      expect(await guest(', "authorName", "guestId"', ['x'.repeat(41), GUEST_ID], 's-6')).toBe(
        'artifactMarks_source_check',
      );
      expect(await guest(', "authorName", "guestId"', ['', GUEST_ID], 's-7')).toBe(
        'artifactMarks_source_check',
      );
      expect(await guest(', "authorName", "guestId"', ['Ann', 'short'], 's-8')).toBe(
        'artifactMarks_guestId_check',
      );
      expect(
        await q.refusal(
          `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "authorName", "guestId")
           VALUES ($1, $2, 10, 1, '${PIN}', $3, 'Ann', '${GUEST_ID}')`,
          [fixture.artifactId, fixture.user, fixture.frameId],
        ),
      ).toBe('artifactMarks_source_check');
    });
  },

  beforeDown: async (db) => {
    await db.rows(
      `INSERT INTO "artifactShares" ("id", "linkId", "artifactId", "userId", "access", "emails", "marks")
       VALUES ($1, 'PPPPPPPPPPPPPPPPPPPPPP', $2, $3, 'public', '{}', 'write')`,
      [fixture.publicShareId, fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "source", "shareId", "submissionId", "authorName", "guestId")
       VALUES ($1, $2, 11, 1, '${PIN}', $3, 'external', $4, 's-guest', 'Ann', $5)`,
      [fixture.artifactId, fixture.user, fixture.frameId, fixture.publicShareId, GUEST_ID],
    );
  },

  afterDown: async (db) => {
    const kept = await db.rows(
      `SELECT "id" FROM "artifactMarks" WHERE "artifactId" = $1 ORDER BY "id"`,
      [fixture.artifactId],
    );
    expect(kept.map((row) => Number(row['id']))).toEqual([
      fixture.ownerMarkId,
      fixture.emailMarkId,
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'artifactMarks' AND "column_name" IN ('authorName', 'guestId')`,
      ),
    ).toBe(0);
    const share = await db.one(`SELECT "marks" FROM "artifactShares" WHERE "id" = $1`, [
      fixture.publicShareId,
    ]);
    expect(share['marks']).toBe('read');
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "artifactShares" SET "marks" = 'write' WHERE "id" = $1`, [
          fixture.publicShareId,
        ]),
      ).toBe('artifactShares_marksWrite_check');
    });
  },
};

export default step;
