import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 88 (sessionImages, imageUploads, imageUploadChunks: chat images), over a session from
 * before it. High tier (migration; data integrity): the constraints are what keep an image in one
 * user's session from being another's, a stored image's size from disagreeing with its bytes, a
 * type the hub never serves (SVG) from being stored, a chunk over the cap or an upload past its
 * size from being taken, and a deleted session or upload from leaving bytes behind. A pure add: no
 * row is lost or rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { owner: 0, other: 0, session: '' };

const IMAGE = `INSERT INTO "sessionImages"
  ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data")
  VALUES (gen_random_uuid(), $1, $2, $3, 'a.png', $4, $5, 1, 1, $6, $7)`;

const UPLOAD = `INSERT INTO "imageUploads" ("id", "sessionId", "userId", "name", "mime", "bytes")
  VALUES ($1, $2, $3, 'a.png', 'image/png', $4)`;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
  },

  // Bug caught: images made at migrate time, an image filed in a session under another user, a
  // size that is not its bytes' length, an SVG or other type stored, a user's image with a path or
  // an agent's without one, a position without a message or a message without a position (or a
  // negative one), a chunk over 512 KiB, received past the size, an upload finished while bytes are
  // missing, an image's delete that leaves the upload naming it, or a session's or upload's delete
  // that leaves its images or chunks.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionImages"')).toBe(0);
    const { owner, other, session } = fixture;
    const two = Buffer.from([1, 2]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(IMAGE, [session, owner, 'user', 'image/png', 2, null, two]),
      ).toBeNull();
      expect(await q.refusal(IMAGE, [session, other, 'user', 'image/png', 2, null, two])).toBe(
        'sessionImages_session_fkey',
      );
      expect(await q.refusal(IMAGE, [session, owner, 'user', 'image/png', 3, null, two])).toBe(
        'sessionImages_bytes_check',
      );
      expect(await q.refusal(IMAGE, [session, owner, 'user', 'image/svg+xml', 2, null, two])).toBe(
        'sessionImages_mime_check',
      );
      expect(await q.refusal(IMAGE, [session, owner, 'user', 'image/png', 2, 'a.png', two])).toBe(
        'sessionImages_source_check',
      );
      expect(await q.refusal(IMAGE, [session, owner, 'agent', 'image/png', 2, null, two])).toBe(
        'sessionImages_source_check',
      );
      const upload = crypto.randomUUID();
      expect(await q.refusal(UPLOAD, [upload, session, owner, 10])).toBeNull();
      const chunk = `INSERT INTO "imageUploadChunks" ("uploadId", "offset", "data") VALUES ($1, $2, $3)`;
      expect(await q.refusal(chunk, [upload, 0, Buffer.alloc(4)])).toBeNull();
      expect(await q.refusal(chunk, [upload, 4, Buffer.alloc(512 * 1024 + 1)])).toBe(
        'imageUploadChunks_data_check',
      );
      expect(
        await q.refusal(`UPDATE "imageUploads" SET "received" = 11 WHERE "id" = $1`, [upload]),
      ).toBe('imageUploads_received_check');
      const [image] = await q.rows(`SELECT "id" FROM "sessionImages" LIMIT 1`);
      expect(
        await q.refusal(`UPDATE "imageUploads" SET "imageId" = $2 WHERE "id" = $1`, [
          upload,
          image?.['id'],
        ]),
      ).toBe('imageUploads_finished_check');
      const position = `UPDATE "sessionImages" SET "messageId" = $2, "position" = $3 WHERE "id" = $1`;
      expect(await q.refusal(position, [image?.['id'], null, 0])).toBe(
        'sessionImages_position_check',
      );
      expect(await q.refusal(position, [image?.['id'], crypto.randomUUID(), null])).toBe(
        'sessionImages_position_check',
      );
      expect(await q.refusal(position, [image?.['id'], crypto.randomUUID(), -1])).toBe(
        'sessionImages_position_check',
      );
      // a finished upload goes with the image it names
      const finished = crypto.randomUUID();
      await q.rows(UPLOAD, [finished, session, owner, 2]);
      await q.rows(`UPDATE "imageUploads" SET "received" = 2, "imageId" = $2 WHERE "id" = $1`, [
        finished,
        image?.['id'],
      ]);
      await q.rows(`DELETE FROM "sessionImages" WHERE "id" = $1`, [image?.['id']]);
      expect(
        await q.count('SELECT count(*)::int AS "n" FROM "imageUploads" WHERE "id" = $1', [
          finished,
        ]),
      ).toBe(0);
      await q.rows(IMAGE, [session, owner, 'user', 'image/png', 2, null, two]);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionImages"')).toBe(0);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "imageUploads"')).toBe(0);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "imageUploadChunks"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves a table behind.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT to_regclass('"sessionImages"') AS "a", to_regclass('"imageUploads"') AS "b",
                to_regclass('"imageUploadChunks"') AS "c"`,
      ),
    ).toEqual([{ a: null, b: null, c: null }]);
  },
};

export default step;
