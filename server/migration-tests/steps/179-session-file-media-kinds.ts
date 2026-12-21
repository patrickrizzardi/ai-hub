import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 179 (sessionFiles takes video and archive), over an owner's session holding a text file
 * and a PDF from before it. High tier (data integrity: a check that took a kind with the wrong
 * columns would store a file no reader can show). Bug caught: a file from before that changes or
 * loses its bytes; a video or archive with text or pages, or a size over 50 MiB; a codec on
 * anything but a video; the old caps (an old kind's text, a PDF's pages) loosened; a down that
 * keeps a video the old schema has no place for, or deletes the files it can hold.
 */

const fixture = { session: '', owner: 0, text: '', pdf: '', video: '', archive: '' };

const bytes = Buffer.from([1, 2]);

const FILE = `INSERT INTO "sessionFiles"
  ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "pages", "text", "codec", "data")
  VALUES ($1, $2, $3, 'f', $4, 'x/y', $5, $6, $7, $8, $9)`;

// before the migration there is no codec column
const OLD_FILE = `INSERT INTO "sessionFiles"
  ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "pages", "text", "data")
  VALUES ($1, $2, $3, 'f', $4, 'x/y', $5, $6, $7, $8)`;

const step: Step = {
  declares: {
    constraints: {
      'sessionFiles.sessionFiles_kind_check': 'takes video and archive as well',
      'sessionFiles.sessionFiles_bytes_check': 'takes a file up to 50 MiB, not 20',
      'sessionFiles.sessionFiles_content_check': 'video and archive carry no text and no pages',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.text = crypto.randomUUID();
    fixture.pdf = crypto.randomUUID();
    await db.rows(OLD_FILE, [
      fixture.text,
      fixture.session,
      fixture.owner,
      'text',
      2,
      null,
      'hi',
      bytes,
    ]);
    await db.rows(OLD_FILE, [
      fixture.pdf,
      fixture.session,
      fixture.owner,
      'pdf',
      2,
      3,
      null,
      bytes,
    ]);
  },

  afterUp: async (db) => {
    const { session, owner } = fixture;
    expect(
      await db.rows(
        `SELECT "kind", "bytes", "data" FROM "sessionFiles" WHERE "id" = ANY($1::uuid[]) ORDER BY "kind"`,
        [[fixture.text, fixture.pdf]],
      ),
    ).toEqual([
      { kind: 'pdf', bytes: 2, data: bytes },
      { kind: 'text', bytes: 2, data: bytes },
    ]);
    await db.probe(async (q) => {
      const insert = async (
        kind: string,
        fields: {
          size?: number;
          pages?: number | null;
          text?: string | null;
          codec?: string | null;
        },
      ): Promise<string | null> => {
        const size = fields.size ?? 2;
        return q.refusal(FILE, [
          crypto.randomUUID(),
          session,
          owner,
          kind,
          size,
          fields.pages ?? null,
          fields.text ?? null,
          fields.codec ?? null,
          size === 2 ? bytes : Buffer.alloc(size),
        ]);
      };
      const FIFTY_MIB = 50 * 1024 * 1024;
      expect(await insert('video', { codec: 'h264' })).toBeNull();
      expect(await insert('video', {})).toBeNull();
      expect(await insert('archive', {})).toBeNull();
      expect(await insert('video', { size: FIFTY_MIB })).toBeNull();
      expect(await insert('video', { size: FIFTY_MIB + 1 })).toBe('sessionFiles_bytes_check');
      expect(await insert('video', { text: 'x' })).toBe('sessionFiles_content_check');
      expect(await insert('archive', { pages: 1 })).toBe('sessionFiles_content_check');
      expect(await insert('archive', { codec: 'h264' })).toBe('sessionFiles_codec_check');
      expect(await insert('text', { text: 'hi', codec: 'h264' })).toBe('sessionFiles_codec_check');
      expect(await insert('video', { codec: '' })).toBe('sessionFiles_codec_check');
      expect(await insert('video', { codec: 'x'.repeat(33) })).toBe('sessionFiles_codec_check');
      expect(await insert('audio', {})).not.toBeNull();
      expect(await insert('text', {})).toBe('sessionFiles_content_check');
      expect(await insert('text', { text: 'x'.repeat(256 * 1024 + 1) })).toBe(
        'sessionFiles_content_check',
      );
      expect(await insert('pdf', { pages: 101 })).toBe('sessionFiles_content_check');
    });
  },

  beforeDown: async (db) => {
    fixture.video = crypto.randomUUID();
    fixture.archive = crypto.randomUUID();
    await db.rows(FILE, [
      fixture.video,
      fixture.session,
      fixture.owner,
      'video',
      2,
      null,
      null,
      'vp9',
      bytes,
    ]);
    await db.rows(FILE, [
      fixture.archive,
      fixture.session,
      fixture.owner,
      'archive',
      2,
      null,
      null,
      null,
      bytes,
    ]);
  },

  afterDown: async (db) => {
    const remaining = await db.rows(
      `SELECT "id" FROM "sessionFiles" WHERE "id" = ANY($1::uuid[])`,
      [[fixture.text, fixture.pdf, fixture.video, fixture.archive]],
    );
    expect(remaining.map((row) => (row as { id: string }).id).toSorted()).toEqual(
      [fixture.text, fixture.pdf].toSorted(),
    );
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
           WHERE table_name = 'sessionFiles' AND column_name = 'codec'`,
      ),
    ).toBe(0);
    await db.probe(async (q) => {
      expect(
        await q.refusal(OLD_FILE, [
          crypto.randomUUID(),
          fixture.session,
          fixture.owner,
          'video',
          2,
          null,
          null,
          bytes,
        ]),
      ).not.toBeNull();
    });
  },
};

export default step;
