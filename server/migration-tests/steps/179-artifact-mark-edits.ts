import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  user: 0,
  artifactId: '',
  frameId: '',
  shareId: '',
  sentMarkId: 0,
  unsentMarkId: 0,
};

const PIN = '{"type":"pin","points":[{"x":1,"y":1}]}';

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'mark-edits-owner');
    fixture.artifactId = crypto.randomUUID();
    fixture.frameId = crypto.randomUUID();
    fixture.shareId = crypto.randomUUID();
    await db.rows(
      `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, 't', 1)`,
      [fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactVersions" ("artifactId", "version", "userId") VALUES ($1, 1, $2)`,
      [fixture.artifactId, fixture.user],
    );
    await db.rows(
      `INSERT INTO "artifactShares" ("id", "linkId", "artifactId", "userId", "access", "emails", "marks")
       VALUES ($1, 'CCCCCCCCCCCCCCCCCCCCCC', $2, $3, 'email', '{a@b.co}', 'write')`,
      [fixture.shareId, fixture.artifactId, fixture.user],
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
    fixture.sentMarkId = await db.id(
      `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "comment", "sentAt")
       VALUES ($1, $2, 1, 1, '${PIN}', $3, 'sent text', now())`,
      [fixture.artifactId, fixture.user, fixture.frameId],
    );
    fixture.unsentMarkId = await db.id(
      `INSERT INTO "artifactMarks" ("artifactId", "userId", "number", "version", "shape", "frameId", "comment")
       VALUES ($1, $2, 2, 1, '${PIN}', $3, 'unsent text')`,
      [fixture.artifactId, fixture.user, fixture.frameId],
    );
  },

  afterUp: async (db) => {
    const sent = await db.one(
      `SELECT "sentComment", "sentShape", "deletedAt", "editedByOwner" FROM "artifactMarks" WHERE "id" = $1`,
      [fixture.sentMarkId],
    );
    expect(sent['sentComment']).toBe('sent text');
    expect(sent['sentShape']).toEqual({ type: 'pin', points: [{ x: 1, y: 1 }] });
    expect(sent['deletedAt']).toBeNull();
    expect(sent['editedByOwner']).toBe(false);
    const unsent = await db.one(`SELECT "sentComment" FROM "artifactMarks" WHERE "id" = $1`, [
      fixture.unsentMarkId,
    ]);
    expect(unsent['sentComment']).toBeNull();
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "artifactMarks" SET "deletedAt" = now() WHERE "id" = $1`, [
          fixture.sentMarkId,
        ]),
      ).toBe('artifactMarks_deleted_check');
      expect(
        await q.refusal(
          `UPDATE "artifactMarks" SET "deletedAt" = now(), "deletedBy" = 'owner' WHERE "id" = $1`,
          [fixture.sentMarkId],
        ),
      ).toBeNull();
      expect(
        await q.refusal(`UPDATE "artifactMarks" SET "deletionSentAt" = now() WHERE "id" = $1`, [
          fixture.unsentMarkId,
        ]),
      ).toBe('artifactMarks_deleted_check');
      expect(
        await q.refusal(`UPDATE "artifactMarks" SET "sentComment" = NULL WHERE "id" = $1`, [
          fixture.sentMarkId,
        ]),
      ).toBe('artifactMarks_sentContent_check');
      const insertEdit = async (kind: string, submission: string | null): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "artifactMarkEdits" ("markId", "kind", "actor", "shareId", "submissionId", "at", "applied")
           VALUES ($1, $2, 'a@b.co', $3, $4, now(), true)`,
          [fixture.sentMarkId, kind, submission === null ? null : fixture.shareId, submission],
        );
      expect(await insertEdit('edit', 's1')).toBeNull();
      expect(await insertEdit('delete', 's1')).toBe('artifactMarkEdits_submission_key');
      expect(await insertEdit('rename', 's2')).toBe('artifactMarkEdits_kind_check');
      expect(
        await q.refusal(
          `INSERT INTO "artifactMarkEdits" ("markId", "kind", "actor", "shareId", "at", "applied")
           VALUES ($1, 'edit', 'a@b.co', $2, now(), true)`,
          [fixture.sentMarkId, fixture.shareId],
        ),
      ).toBe('artifactMarkEdits_submission_check');
      expect(
        await q.refusal(
          `INSERT INTO "artifactMarkEdits" ("markId", "kind", "actor", "at", "applied")
           VALUES ($1, 'edit', 'owner', now(), false)`,
          [fixture.sentMarkId],
        ),
      ).toBe('artifactMarkEdits_applied_check');
      expect(await insertEdit('edit', null)).toBeNull();
    });
  },

  beforeDown: async (db) => {
    await db.rows(
      `UPDATE "artifactMarks" SET "deletedAt" = now(), "deletedBy" = 'owner' WHERE "id" = $1`,
      [fixture.unsentMarkId],
    );
    await db.rows(
      `INSERT INTO "artifactMarkEdits" ("markId", "kind", "actor", "at", "applied")
       VALUES ($1, 'delete', 'owner', now(), true)`,
      [fixture.unsentMarkId],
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
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'artifactMarks'
            AND "column_name" IN ('deletedAt', 'deletedBy', 'deletionSentAt', 'editedAt', 'editedByOwner', 'sentComment', 'sentShape')`,
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables" WHERE "table_name" = 'artifactMarkEdits'`,
      ),
    ).toBe(0);
  },
};

export default step;
