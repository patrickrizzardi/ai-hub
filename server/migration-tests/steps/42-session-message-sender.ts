import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 42 (sessionMessages.fromSessionId), over a stored transcript, read through the
 * transcript route's own code once every migration is up.
 */

const MIGRATION = '42-session-message-sender';
const fixture = { owner: 0, sessionId: '', sender: '' };

// A user message entry as the CLI stores it, written as raw SQL so it works on either side of the
// migration.
const insertMessage = async (
  q: Queries,
  content: string,
  fromSessionId?: string,
): Promise<void> => {
  const payload = JSON.stringify({
    type: 'user',
    uuid: crypto.randomUUID(),
    timestamp: '2026-10-31T06:00:01.000Z',
    message: { role: 'user', content },
  });
  await (fromSessionId === undefined
    ? q.rows(
        `INSERT INTO "sessionMessages" ("sessionId", "subpath", "type", "payload", "createdAt")
         VALUES ($1, '', 'user', $2, now())`,
        [fixture.sessionId, payload],
      )
    : q.rows(
        `INSERT INTO "sessionMessages"
           ("sessionId", "subpath", "type", "payload", "fromSessionId", "createdAt")
         VALUES ($1, '', 'user', $2, $3, now())`,
        [fixture.sessionId, payload, fromSessionId],
      ));
};

const senderColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable" FROM "information_schema"."columns"
     WHERE "table_name" = 'sessionMessages' AND "column_name" = 'fromSessionId'`,
  );

const countMessages = async (q: Queries): Promise<number> =>
  q.count(`SELECT count(*)::int AS "n" FROM "sessionMessages" WHERE "sessionId" = $1`, [
    fixture.sessionId,
  ]);

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.sessionId = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
    fixture.sender = crypto.randomUUID();
    // stored before senders were recorded: one the owner typed, one the hub wrapped as its own
    await insertMessage(db, 'build the login page');
    await insertMessage(db, '<hub-message>\nAn agent you dispatched has finished.\n</hub-message>');
  },

  // Bug caught: a column that is not nullable or gets a default, so old rows or every entry that is
  // not a session's message claim a sender.
  afterUp: async (db) => {
    expect(await senderColumn(db)).toEqual([{ is_nullable: 'YES' }]);
  },

  // Bug caught: old rows not read as before (the owner's as the owner's, a hub-wrapped one as the
  // hub's), or a sender written and not read back.
  atLatest: async (db) => {
    const transcript = await import('../../modules/sessions/transcript');
    await insertMessage(db, 'please review', fixture.sender);
    const senders = (
      await transcript.findTranscript(fixture.owner, fixture.sessionId, {})
    ).messages.map((entry) => (entry.type === 'message' ? entry.from : entry.type));
    expect(senders).toEqual([
      { kind: 'user' },
      { kind: 'hub' },
      { kind: 'session', sessionId: fixture.sender },
    ]);
  },

  // Bug caught: a rollback that leaves the column or loses the transcript, or an up after it that
  // brings a sender back.
  afterDown: async (db) => {
    expect(await senderColumn(db)).toEqual([]);
    expect(await countMessages(db)).toBe(3);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        await q.rows(
          `SELECT "fromSessionId" FROM "sessionMessages" WHERE "sessionId" = $1 ORDER BY "id"`,
          [fixture.sessionId],
        ),
      ).toEqual([{ fromSessionId: null }, { fromSessionId: null }, { fromSessionId: null }]);
    });
  },
};

export default step;
