import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newSeat, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  user: 0,
  account: 0,
  watcherSeat: 0,
  watcherAgent: 0,
  leadSeat: 0,
  rootSession: '',
};

const insertLine = async (q: Queries, kind: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind") VALUES ($1, $2, $3, $4)`,
    [fixture.user, fixture.watcherSeat, fixture.leadSeat, kind],
  );

const insertSession = async (q: Queries, mode: string): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "mode", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), now())`,
    [crypto.randomUUID(), fixture.account, fixture.user, mode],
  );

const step: Step = {
  declares: {
    constraints: {
      'orgLines.orgLines_kind_check': 'redefined: gains the value observe',
      'sessions.sessions_mode_check': 'redefined: gains the value observe',
    },
  },

  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'observer lines');
    fixture.account = await newAccount(db, fixture.user);
    [fixture.watcherSeat, fixture.watcherAgent] = await newSeat(db, fixture.user, 'watcher');
    [fixture.leadSeat] = await newSeat(db, fixture.user, 'lead');
    fixture.rootSession = await newSession(db, {
      accountId: fixture.account,
      userId: fixture.user,
    });
  },

  // High: the new line kind and session mode accepted and made-up ones still refused, and the three
  // observer tables take a row that names an existing tree
  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      expect(await insertLine(q, 'observe')).toBeNull();
      expect(await insertLine(q, 'watch')).toBe('orgLines_kind_check');
      expect(await insertSession(q, 'observe')).toBeNull();
      expect(await insertSession(q, 'watch')).toBe('sessions_mode_check');
      const observerId = await q.id(
        `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
         VALUES ($1, $2, $3, $3)`,
        [fixture.user, fixture.watcherAgent, fixture.rootSession],
      );
      await q.rows(
        `INSERT INTO "observerCursors" ("observerId", "watchedSessionId", "lastMessageId") VALUES ($1, $2, 5)`,
        [observerId, fixture.rootSession],
      );
      await q.rows(
        `INSERT INTO "observerSuggestions" ("observerId", "targetSessionId", "text") VALUES ($1, $2, 'a suggestion')`,
        [observerId, fixture.rootSession],
      );
      expect(
        await q.refusal(
          `INSERT INTO "observerSuggestions" ("observerId", "targetSessionId", "text") VALUES ($1, $2, 'x')`,
          [observerId, crypto.randomUUID()],
        ),
      ).toBe('observerSuggestions_target_fkey');
      expect(
        await q.refusal(
          `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
           VALUES ($1, $2, $3, $3)`,
          [fixture.user, fixture.watcherAgent, fixture.rootSession],
        ),
      ).toBe('observerSessions_tree_key');
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [fixture.rootSession]);
      for (const table of ['observerSessions', 'observerCursors', 'observerSuggestions']) {
        expect(await q.count(`SELECT count(*)::int AS "n" FROM "${table}"`)).toBe(0);
      }
    });
  },

  // High: a down that fails on an observe line or an observe session stored after the up, or leaves
  // an observer session running with every tool
  beforeDown: async (db: Db) => {
    await db.rows(
      `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind") VALUES ($1, $2, $3, 'observe')`,
      [fixture.user, fixture.watcherSeat, fixture.leadSeat],
    );
    await db.rows(
      `INSERT INTO "sessions" ("id", "accountId", "userId", "mode", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, 'observe', now(), now())`,
      [crypto.randomUUID(), fixture.account, fixture.user],
    );
  },

  afterDown: async (db: Db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "orgLines" WHERE "userId" = $1 AND "kind" = 'observe'`,
        [fixture.user],
      ),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "sessions" WHERE "userId" = $1 AND "mode" = 'consult'`,
        [fixture.user],
      ),
    ).toBe(1);
  },
};

export default step;
