import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { owner: 0, other: 0, session: '', target: '' };

const REACTION = `INSERT INTO "sessionReactions"
  ("id", "sessionId", "userId", "targetKind", "targetId", "emoji", "quote", "state", "failure",
   "deliveredAt", "removedAt")
  VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'a quote', $6, $7, $8, $9)`;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.target = crypto.randomUUID();
  },

  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionReactions"')).toBe(0);
    const { owner, other, session, target } = fixture;
    const now = new Date();
    interface Insert {
      userId?: number;
      kind?: string;
      id?: string;
      emoji?: string;
      state?: string;
      failure?: string | null;
      deliveredAt?: Date | null;
      removedAt?: Date | null;
    }
    const insert = (fields: Insert): Array<unknown> => [
      session,
      fields.userId ?? owner,
      fields.kind ?? 'message',
      fields.id ?? target,
      fields.emoji ?? '👍',
      fields.state ?? 'queued',
      fields.failure ?? null,
      fields.deliveredAt ?? null,
      fields.removedAt ?? null,
    ];
    await db.probe(async (q) => {
      const refusal = async (fields: Insert): Promise<string | null> =>
        q.refusal(REACTION, insert(fields));
      expect(await refusal({ userId: other })).toBe('sessionReactions_session_fkey');
      expect(await refusal({})).toBeNull();
      expect(await refusal({})).toBe('sessionReactions_one_active');
      expect(await refusal({ emoji: '❤️' })).toBeNull();
      expect(await refusal({ id: crypto.randomUUID() })).toBeNull();
      expect(await refusal({ removedAt: now })).toBeNull();
      expect(await refusal({ kind: 'image', state: 'failed', failure: 'x' })).toBeNull();
      expect(await refusal({ kind: 'file', state: 'failed' })).toBe(
        'sessionReactions_failure_check',
      );
      expect(await refusal({ kind: 'file', failure: 'x' })).toBe('sessionReactions_failure_check');
      expect(await refusal({ kind: 'file', state: 'delivered' })).toBe(
        'sessionReactions_delivered_check',
      );
      expect(await refusal({ kind: 'file', deliveredAt: now })).toBe(
        'sessionReactions_delivered_check',
      );
      expect(await refusal({ kind: 'file', state: 'delivered', deliveredAt: now })).toBeNull();
      expect(await refusal({ kind: 'video' })).toBe('sessionReactions_targetKind_check');
      expect(await refusal({ kind: 'file', state: 'sent' })).toBe('sessionReactions_state_check');
      expect(await refusal({ kind: 'file', emoji: '' })).toBe('sessionReactions_emoji_check');
      expect(await refusal({ kind: 'file', emoji: 'x'.repeat(21) })).toBe(
        'sessionReactions_emoji_check',
      );
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionReactions"')).toBe(0);
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name = 'sessionReactions'`,
      ),
    ).toBe(0);
  },
};

export default step;
