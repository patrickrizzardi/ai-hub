import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { user: 0, other: 0, artifactId: '' };

const LINK_ID = 'AAAAAAAAAAAAAAAAAAAAAA';

const insertShare = async (
  q: Queries,
  fields: { linkId: string; userId: number; access: string; emails: string },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "artifactShares" ("linkId", "artifactId", "userId", "access", "emails")
     VALUES ($1, $2, $3, $4, $5::text[])`,
    [fields.linkId, fixture.artifactId, fields.userId, fields.access, fields.emails],
  );

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'share-owner');
    fixture.other = await newUser(db, 'share-other');
    fixture.artifactId = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, 't', 1)`,
      [fixture.artifactId, fixture.user],
    );
  },

  afterUp: async (db) => {
    await db.probe(async (q) => {
      expect(
        await insertShare(q, {
          linkId: LINK_ID,
          userId: fixture.user,
          access: 'public',
          emails: '{}',
        }),
      ).toBeNull();
      expect(
        await insertShare(q, {
          linkId: LINK_ID,
          userId: fixture.user,
          access: 'public',
          emails: '{}',
        }),
      ).toBe('artifactShares_linkId_key');
      expect(
        await insertShare(q, {
          linkId: 'short',
          userId: fixture.user,
          access: 'public',
          emails: '{}',
        }),
      ).toBe('artifactShares_linkId_check');
      expect(
        await insertShare(q, {
          linkId: 'BBBBBBBBBBBBBBBBBBBBBB',
          userId: fixture.user,
          access: 'email',
          emails: '{}',
        }),
      ).toBe('artifactShares_emails_check');
      expect(
        await insertShare(q, {
          linkId: 'CCCCCCCCCCCCCCCCCCCCCC',
          userId: fixture.user,
          access: 'public',
          emails: '{a@b.co}',
        }),
      ).toBe('artifactShares_emails_check');
      expect(
        await insertShare(q, {
          linkId: 'DDDDDDDDDDDDDDDDDDDDDD',
          userId: fixture.other,
          access: 'public',
          emails: '{}',
        }),
      ).toBe('artifactShares_artifact_fkey');

      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [fixture.artifactId]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "artifactShares" WHERE "linkId" = $1`, [
          LINK_ID,
        ]),
      ).toBe(0);
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'artifactShares'`,
      ),
    ).toBe(0);
  },
};

export default step;
