import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 151 (sessionFiles: PDFs, text and Office files in chat; imageUploads takes any type up
 * to 20 MiB and a finished upload names an image or a file), over an image upload from before it.
 * High tier (migration; data integrity): the constraints keep a file in one user's session, a
 * stored size from disagreeing with its bytes, a PDF from carrying text and any other kind from
 * lacking it, a position from standing without a message, and a finished upload from naming both
 * or neither of an image and a file; the cascades leave no bytes behind; the down must lose only
 * file uploads and files. The up changes no row; it redefines two upload checks (wider) and drops
 * the image-only type check, which it declares.
 */

const fixture = { owner: 0, other: 0, session: '', imageUpload: '' };

const FILE = `INSERT INTO "sessionFiles"
  ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "pages", "text", "data")
  VALUES ($1, $2, $3, 'a.pdf', $4, 'application/pdf', $5, $6, $7, $8)`;

const UPLOAD = `INSERT INTO "imageUploads" ("id", "sessionId", "userId", "name", "mime", "bytes")
  VALUES ($1, $2, $3, 'a.bin', $4, $5)`;

const COUNT_UPLOADS = `SELECT count(*)::int AS "n" FROM "imageUploads" WHERE "id" = $1`;

const MIB = 1024 * 1024;

const step: Step = {
  declares: {
    constraints: {
      'imageUploads.imageUploads_mime_check':
        'dropped: an upload may be a file of any type; images are still checked when it finishes',
      'imageUploads.imageUploads_bytes_check': 'the cap rises from 10 MiB to 20 MiB, a file',
      'imageUploads.imageUploads_finished_check':
        'a finished upload names its image or its file, never both',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.imageUpload = crypto.randomUUID();
    await db.rows(UPLOAD, [fixture.imageUpload, fixture.session, fixture.owner, 'image/png', 10]);
  },

  // Bug caught: a file filed under another user's session, a size that is not its bytes' length, a
  // kind outside the five, a PDF with text or without pages (or over 100), another kind without
  // text or with pages or with text over 256 KiB, a position without a message, an upload that
  // names no file and no image yet counts as finished, an upload over 20 MiB or of a non-image
  // type refused, a file's delete that leaves its upload, or a session's delete that leaves files.
  afterUp: async (db) => {
    const { owner, other, session, imageUpload } = fixture;
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionFiles"')).toBe(0);
    expect(await db.count(COUNT_UPLOADS, [imageUpload])).toBe(1);
    const two = Buffer.from([1, 2]);
    const pdf = ['pdf', 2, 3, null, two] as const;
    await db.probe(async (q) => {
      const fileId = crypto.randomUUID();
      expect(await q.refusal(FILE, [fileId, session, owner, ...pdf])).toBeNull();
      expect(await q.refusal(FILE, [crypto.randomUUID(), session, other, ...pdf])).toBe(
        'sessionFiles_session_fkey',
      );
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'pdf', 3, 3, null, two]),
      ).toBe('sessionFiles_bytes_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'zip', 2, null, 'x', two]),
      ).toBe('sessionFiles_kind_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'pdf', 2, 3, 'text', two]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'pdf', 2, 101, null, two]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'pdf', 2, null, null, two]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'text', 2, null, null, two]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'docx', 2, 1, 'x', two]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [
          crypto.randomUUID(),
          session,
          owner,
          'text',
          2,
          null,
          'x'.repeat(256 * 1024 + 1),
          two,
        ]),
      ).toBe('sessionFiles_content_check');
      expect(
        await q.refusal(FILE, [crypto.randomUUID(), session, owner, 'text', 2, null, 'x', two]),
      ).toBeNull();

      const position = `UPDATE "sessionFiles" SET "messageId" = $2, "position" = $3 WHERE "id" = $1`;
      expect(await q.refusal(position, [fileId, null, 0])).toBe('sessionFiles_position_check');
      expect(await q.refusal(position, [fileId, crypto.randomUUID(), null])).toBe(
        'sessionFiles_position_check',
      );
      expect(await q.refusal(position, [fileId, crypto.randomUUID(), -1])).toBe(
        'sessionFiles_position_check',
      );

      // the widened upload: any type, up to 20 MiB, no more
      expect(
        await q.refusal(UPLOAD, [crypto.randomUUID(), session, owner, 'text/x', 20 * MIB]),
      ).toBeNull();
      expect(
        await q.refusal(UPLOAD, [crypto.randomUUID(), session, owner, 'text/x', 20 * MIB + 1]),
      ).toBe('imageUploads_bytes_check');

      // finished: a file or an image, never both and never neither
      const upload = crypto.randomUUID();
      await q.rows(UPLOAD, [upload, session, owner, 'application/pdf', 2]);
      const finish = `UPDATE "imageUploads" SET "received" = $2, "fileId" = $3 WHERE "id" = $1`;
      expect(await q.refusal(finish, [upload, 1, fileId])).toBe('imageUploads_finished_check');
      expect(await q.refusal(finish, [upload, 2, null])).toBeNull();
      const image = await q.one(
        `INSERT INTO "sessionImages"
           ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data")
           VALUES (gen_random_uuid(), $1, $2, 'user', 'a.png', 'image/png', 2, 1, 1, NULL, $3)
           RETURNING "id"`,
        [session, owner, two],
      );
      expect(
        await q.refusal(
          `UPDATE "imageUploads" SET "received" = 2, "fileId" = $2, "imageId" = $3 WHERE "id" = $1`,
          [upload, fileId, image['id']],
        ),
      ).toBe('imageUploads_finished_check');
      await q.rows(finish, [upload, 2, fileId]);
      expect(await q.count(COUNT_UPLOADS, [upload])).toBe(1);
      await q.rows(`DELETE FROM "sessionFiles" WHERE "id" = $1`, [fileId]);
      expect(await q.count(COUNT_UPLOADS, [upload])).toBe(0);

      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionFiles"')).toBe(0);
    });
  },

  // A file upload (finished into a file) and a pending upload of another type: the down removes
  // both and keeps the image upload from before the migration.
  beforeDown: async (db) => {
    const { owner, session } = fixture;
    const fileId = crypto.randomUUID();
    await db.rows(FILE, [fileId, session, owner, 'pdf', 2, 3, null, Buffer.from([1, 2])]);
    const finished = crypto.randomUUID();
    await db.rows(UPLOAD, [finished, session, owner, 'application/pdf', 2]);
    await db.rows(`UPDATE "imageUploads" SET "received" = 2, "fileId" = $2 WHERE "id" = $1`, [
      finished,
      fileId,
    ]);
    await db.rows(UPLOAD, [crypto.randomUUID(), session, owner, 'text/csv', 5]);
    // a file announced with an image type, over the image cap: the old bytes check would refuse it
    await db.rows(UPLOAD, [crypto.randomUUID(), session, owner, 'image/png', 15 * MIB]);
  },

  // Bug caught: a down that leaves sessionFiles or the fileId column, deletes the image upload, keeps
  // a file upload, or fails on a file announced as an image over 10 MiB (so the old image-only checks fail), or does not put the old checks back.
  afterDown: async (db) => {
    const { owner, session, imageUpload } = fixture;
    expect(await db.rows(`SELECT to_regclass('"sessionFiles"') AS "t"`)).toEqual([{ t: null }]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
           WHERE table_name = 'imageUploads' AND column_name = 'fileId'`,
      ),
    ).toBe(0);
    expect(await db.count(COUNT_UPLOADS, [imageUpload])).toBe(1);
    expect(await db.count('SELECT count(*)::int AS "n" FROM "imageUploads"')).toBe(1);
    await db.probe(async (q) => {
      expect(await q.refusal(UPLOAD, [crypto.randomUUID(), session, owner, 'text/csv', 5])).toBe(
        'imageUploads_mime_check',
      );
      expect(
        await q.refusal(UPLOAD, [crypto.randomUUID(), session, owner, 'image/png', 10 * MIB + 1]),
      ).toBe('imageUploads_bytes_check');
    });
  },
};

export default step;
