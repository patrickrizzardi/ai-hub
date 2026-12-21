import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 179 (sessionReactions: the owner's reactions to what an agent said), over a session from
 * before it. High tier (migration; data integrity): the constraints are what keep a reaction in one
 * user's session from being another's, a target from holding the same emoji twice while it is
 * active (a second add would send the agent the same reaction twice), a failed reaction from having
 * no reason or a delivered one from having no delivery time, and a deleted session from leaving its
 * reactions behind. A pure add: no row is lost or rewritten.
 */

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

  // Bug caught: reactions made at migrate time, a reaction filed in a session under another user, an
  // active duplicate of one emoji on one target (while a removed one, or the same emoji on another
  // target, is fine), a failed reaction with no reason or a reason on one that did not fail, a
  // delivered reaction with no delivery time (or a queued one with it), an unknown kind or state, an
  // empty or oversized emoji, or a session's delete that leaves its reactions.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionReactions"')).toBe(0);
    const { owner, other, session, target } = fixture;
    const now = new Date();
    const add = (
      userId: number,
      kind: string,
      id: string,
      emoji: string,
      state: string,
      failure: string | null,
      deliveredAt: Date | null,
      removedAt: Date | null,
    ) => [session, userId, kind, id, emoji, state, failure, deliveredAt, removedAt];
    await db.probe(async (q) => {
      expect(
        await q.refusal(REACTION, add(other, 'message', target, '👍', 'queued', null, null, null)),
      ).toBe('sessionReactions_session_fkey');
      expect(
        await q.refusal(REACTION, add(owner, 'message', target, '👍', 'queued', null, null, null)),
      ).toBeNull();
      expect(
        await q.refusal(REACTION, add(owner, 'message', target, '👍', 'queued', null, null, null)),
      ).toBe('sessionReactions_one_active');
      expect(
        await q.refusal(REACTION, add(owner, 'message', target, '❤️', 'queued', null, null, null)),
      ).toBeNull();
      expect(
        await q.refusal(
          REACTION,
          add(owner, 'message', crypto.randomUUID(), '👍', 'queued', null, null, null),
        ),
      ).toBeNull();
      expect(
        await q.refusal(REACTION, add(owner, 'message', target, '👍', 'queued', null, null, now)),
      ).toBeNull();
      expect(
        await q.refusal(REACTION, add(owner, 'image', target, '👍', 'failed', 'x', null, null)),
      ).toBeNull();
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'failed', null, null, null)),
      ).toBe('sessionReactions_failure_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'queued', 'x', null, null)),
      ).toBe('sessionReactions_failure_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'delivered', null, null, null)),
      ).toBe('sessionReactions_delivered_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'queued', null, now, null)),
      ).toBe('sessionReactions_delivered_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'delivered', null, now, null)),
      ).toBeNull();
      expect(
        await q.refusal(REACTION, add(owner, 'video', target, '👍', 'queued', null, null, null)),
      ).toBe('sessionReactions_targetKind_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '👍', 'sent', null, null, null)),
      ).toBe('sessionReactions_state_check');
      expect(
        await q.refusal(REACTION, add(owner, 'file', target, '', 'queued', null, null, null)),
      ).toBe('sessionReactions_emoji_check');
      expect(
        await q.refusal(
          REACTION,
          add(owner, 'file', target, 'x'.repeat(21), 'queued', null, null, null),
        ),
      ).toBe('sessionReactions_emoji_check');
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionReactions"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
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
