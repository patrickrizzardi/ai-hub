import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { session: '' };

const step: Step = {
  seed: async (db) => {
    const owner = await newUser(db, 'owner');
    const account = await newAccount(db, owner);
    fixture.session = await newSession(db, { accountId: account, userId: owner });
  },

  afterUp: async (db) => {
    expect(
      await db.rows(`SELECT "ownerReply" FROM "sessions" WHERE "id" = $1`, [fixture.session]),
    ).toEqual([{ ownerReply: null }]);
    await db.probe(async (q) => {
      const set = async (value: string | null): Promise<string | null> =>
        q.refusal(`UPDATE "sessions" SET "ownerReply" = $1 WHERE "id" = $2`, [
          value,
          fixture.session,
        ]);
      expect(await set('waiting')).toBeNull();
      expect(await set('done')).toBeNull();
      expect(await set('unknown')).toBeNull();
      expect(await set(null)).toBeNull();
      expect(await set('asking')).toBe('sessions_ownerReply_check');
    });
  },

  afterDown: async (db) => {
    expect(await db.rows(`SELECT "id" FROM "sessions" WHERE "id" = $1`, [fixture.session])).toEqual(
      [{ id: fixture.session }],
    );
  },
};

export default step;
