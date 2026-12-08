import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 152 (sessionFiles gains source, path and the forwardedFrom* columns: files an agent
 * shares and files passed between sessions), over a file from before it. High tier (migration;
 * data integrity): a file from before keeps its bytes and reads as the owner's upload; the checks
 * tie an agent's file to a path, a forward to its sender, and no other source to either; the
 * original of a copy going leaves the copy; the down must lose only agent files and keep forward copies. The
 * up changes no row and redefines nothing that existed except the unsent index, which it declares.
 */

const fixture = {
  owner: 0,
  session: '',
  existing: '',
  agentFile: '',
  forwardCopy: '',
  ownerFile: '',
};

const FILE = `INSERT INTO "sessionFiles"
  ("id", "sessionId", "userId", "name", "kind", "mime", "bytes", "text", "data")
  VALUES ($1, $2, $3, 'a.txt', 'text', 'text/plain', 2, 'hi', $4)`;

const SOURCED = `INSERT INTO "sessionFiles"
  ("id", "sessionId", "userId", "source", "path", "forwardedFromFileId", "forwardedBySessionId",
   "forwardedByAgentName", "name", "kind", "mime", "bytes", "text", "data")
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'a.txt', 'text', 'text/plain', 2, 'hi', $9)`;

const two = Buffer.from([1, 2]);

const step: Step = {
  declares: {
    indexes: {
      'sessionFiles.sessionFiles_unsent':
        'now serves the sweep of the two sources that wait for a message, not the agent files',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.existing = crypto.randomUUID();
    await db.rows(FILE, [fixture.existing, fixture.session, fixture.owner, two]);
  },

  // Bug caught: a file from before that loses its bytes or reads as anything but an upload; an
  // agent's file without a path, or a path on any other source; a forward without its sender's
  // session and agent name, or a sender's tag on any other source; a source outside the three; an
  // original's delete that deletes or fails on its copy instead of nulling the link.
  afterUp: async (db) => {
    const { owner, session, existing } = fixture;
    expect(
      await db.rows(
        `SELECT "source", "path", "forwardedFromFileId", "data" FROM "sessionFiles" WHERE "id" = $1`,
        [existing],
      ),
    ).toEqual([{ source: 'user', path: null, forwardedFromFileId: null, data: two }]);
    await db.probe(async (q) => {
      const id = (): string => crypto.randomUUID();
      const insert = async (
        source: string,
        tags: {
          path?: string | null;
          from?: string | null;
          by?: string | null;
          name?: string | null;
        } = {},
      ): Promise<string | null> =>
        q.refusal(SOURCED, [
          id(),
          session,
          owner,
          source,
          tags.path ?? null,
          tags.from ?? null,
          tags.by ?? null,
          tags.name ?? null,
          two,
        ]);
      const sender = { by: 'session-1', name: 'Coder' };
      expect(await insert('user')).toBeNull();
      expect(await insert('agent', { path: 'out/a.txt' })).toBeNull();
      expect(await insert('forward', { from: existing, ...sender })).toBeNull();
      expect(await insert('forward', sender)).toBeNull();
      expect(await insert('agent')).toBe('sessionFiles_source_check');
      expect(await insert('agent', { path: '' })).toBe('sessionFiles_source_check');
      expect(await insert('user', { path: 'out/a.txt' })).toBe('sessionFiles_source_check');
      expect(await insert('forward', { path: 'out/a.txt', ...sender })).toBe(
        'sessionFiles_source_check',
      );
      expect(await insert('other')).toBe('sessionFiles_source_check');
      expect(await insert('forward', { from: existing })).toBe('sessionFiles_forward_check');
      expect(await insert('forward', { from: existing, by: 'session-1' })).toBe(
        'sessionFiles_forward_check',
      );
      expect(await insert('user', sender)).toBe('sessionFiles_forward_check');
      expect(await insert('agent', { path: 'out/a.txt', from: existing })).toBe(
        'sessionFiles_forward_check',
      );

      const copy = id();
      expect(
        await q.refusal(SOURCED, [copy, session, owner, 'forward', null, existing, 's', 'C', two]),
      ).toBeNull();
      await q.rows(`DELETE FROM "sessionFiles" WHERE "id" = $1`, [existing]);
      expect(
        await q.rows(
          `SELECT "forwardedFromFileId", "forwardedBySessionId" FROM "sessionFiles" WHERE "id" = $1`,
          [copy],
        ),
      ).toEqual([{ forwardedFromFileId: null, forwardedBySessionId: 's' }]);
    });
  },

  // An agent's file and a forward: the down removes the agent's file and keeps the forward and the
  // owner's file.
  beforeDown: async (db) => {
    const { owner, session } = fixture;
    fixture.agentFile = crypto.randomUUID();
    fixture.forwardCopy = crypto.randomUUID();
    fixture.ownerFile = crypto.randomUUID();
    await db.rows(FILE, [fixture.ownerFile, session, owner, two]);
    await db.rows(SOURCED, [
      fixture.agentFile,
      session,
      owner,
      'agent',
      'out/a.txt',
      null,
      null,
      null,
      two,
    ]);
    await db.rows(SOURCED, [
      fixture.forwardCopy,
      session,
      owner,
      'forward',
      null,
      null,
      's',
      'C',
      two,
    ]);
  },

  // Bug caught: a down that leaves a column or check behind, keeps an agent file (the old schema
  // has no place for it), or deletes a forward copy or the owner's files (the old schema holds both).
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
           WHERE table_name = 'sessionFiles'
             AND column_name IN ('source', 'path', 'forwardedFromFileId', 'forwardedBySessionId', 'forwardedByAgentName')`,
      ),
    ).toBe(0);
    const remaining = await db.rows(
      `SELECT "id" FROM "sessionFiles" WHERE "sessionId" = $1 AND "id" = ANY($2::uuid[])`,
      [fixture.session, [fixture.agentFile, fixture.forwardCopy, fixture.ownerFile]],
    );
    expect(remaining.map((row) => (row as { id: string }).id).toSorted()).toEqual(
      [fixture.forwardCopy, fixture.ownerFile].toSorted(),
    );
  },
};

export default step;
