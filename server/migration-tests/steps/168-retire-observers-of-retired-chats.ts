import { expect } from 'bun:test';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 168 (retires the live observer sessions of retired chats). High tier (migration; it
 * rewrites rows of the live data): a live observer whose watched chat is retired is retired, as on
 * the Dell; an observer of a live chat, and one the owner retired by hand, are left as they are;
 * updatedAt stays; and the down restores exactly the rows up changed.
 */

const fixture = {
  retiredChat: '',
  liveObserverOfRetired: '',
  handRetiredObserverOfRetired: '',
  liveChat: '',
  observerOfLive: '',
  handRetiredObserverOfLive: '',
};

const stateOf = `SELECT "retired", "updatedAt" FROM "sessions" WHERE "id" = $1`;

const step: Step = {
  declares: {
    columns: {
      'sessions.retired': 'live observers of a retired chat are retired, as the cascade does',
    },
  },

  seed: async (db) => {
    const user = await newUser(db, 'retire-observers');
    const account = await newAccount(db, user);
    const make = async (extra = ''): Promise<string> => {
      const id = await newSession(db, { accountId: account, userId: user });
      await db.rows(`UPDATE "sessions" SET "updatedAt" = '2026-01-01' ${extra} WHERE "id" = $1`, [
        id,
      ]);
      return id;
    };
    const watch = async (chat: string, observer: string): Promise<void> => {
      const agent = await newAgent(db, user, `observer ${observer}`);
      await db.rows(
        `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
         VALUES ($1, $2, $3, $4)`,
        [user, agent, chat, observer],
      );
    };
    fixture.retiredChat = await make(', "retired" = true');
    fixture.liveObserverOfRetired = await make();
    fixture.handRetiredObserverOfRetired = await make(', "retired" = true');
    fixture.liveChat = await make();
    fixture.observerOfLive = await make();
    fixture.handRetiredObserverOfLive = await make(', "retired" = true');
    await watch(fixture.retiredChat, fixture.liveObserverOfRetired);
    await watch(fixture.retiredChat, fixture.handRetiredObserverOfRetired);
    await watch(fixture.liveChat, fixture.observerOfLive);
    await watch(fixture.liveChat, fixture.handRetiredObserverOfLive);
  },

  // Bug caught (card #2429): a live observer left on a retired chat (it pulls the chat back into
  // the list), an observer of a live chat or one retired by hand changed, updatedAt (the last
  // activity that orders the list) bumped by the rewrite.
  afterUp: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    expect(
      await Promise.all(
        [
          fixture.liveObserverOfRetired,
          fixture.handRetiredObserverOfRetired,
          fixture.observerOfLive,
          fixture.handRetiredObserverOfLive,
        ].map(retired),
      ),
    ).toEqual([true, true, false, true]);
    const { updatedAt } = await db.one(stateOf, [fixture.liveObserverOfRetired]);
    expect((updatedAt as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "observerSessions" AS "link"
         JOIN "sessions" AS "chat" ON "chat"."id" = "link"."rootSessionId"
         JOIN "sessions" AS "observer" ON "observer"."id" = "link"."sessionId"
         WHERE "chat"."retired" AND NOT "observer"."retired"`,
      ),
    ).toBe(0);
  },

  // Bug caught: a down that un-retires an observer the owner retired by hand, or leaves the
  // backfilled observers retired, or the record behind.
  afterDown: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    expect(
      await Promise.all(
        [
          fixture.liveObserverOfRetired,
          fixture.handRetiredObserverOfRetired,
          fixture.handRetiredObserverOfLive,
        ].map(retired),
      ),
    ).toEqual([false, true, true]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'retireBackfilledObservers'`,
      ),
    ).toBe(0);
  },
};

export default step;
