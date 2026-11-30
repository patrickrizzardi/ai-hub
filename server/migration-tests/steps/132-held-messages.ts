import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 132 (heldMessages), over a user with a session and a second user with one. High tier
 * (migration; data integrity: the keys keep one message from being held twice or out of order, and
 * keep a row off another user's session). A pure add: no row is lost or rewritten, which the chain's
 * judgement of the up shows with no declaration here. The down drops the table and the messages
 * held in it, which is its documented effect.
 */

const fixture = { user: 0, other: 0, session: '', otherSession: '' };

const insertHeld = async (
  q: Queries,
  fields: Record<string, unknown> = {},
): Promise<string | null> => {
  const row: Record<string, unknown> = {
    sessionId: fixture.session,
    id: randomUUID(),
    userId: fixture.user,
    position: 1,
    shape: 'prompt',
    blocks: JSON.stringify(['hello']),
    ...fields,
  };
  const names = Object.keys(row);
  return q.refusal(
    `INSERT INTO "heldMessages" (${names.map((name) => `"${name}"`).join(', ')})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
};

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    fixture.otherSession = await newSession(db, {
      accountId: await newAccount(db, fixture.other),
      userId: fixture.other,
    });
  },

  // Bug caught (data integrity): two messages at one position of a session (order lost); one id held
  // twice; a negative position refused (an interrupt's follow-up goes ahead); a shape outside its set;
  // blocks that are not a list; a row in another user's session; a deleted session's rows left behind.
  afterUp: async (db) => {
    const sameId = randomUUID();
    await db.probe(async (q) => {
      expect(await insertHeld(q, { id: sameId })).toBeNull();
      expect(await insertHeld(q)).toBe('heldMessages_position_key');
      expect(await insertHeld(q, { id: sameId, position: 2 })).toBe('heldMessages_pkey');
      expect(await insertHeld(q, { position: -1 })).toBeNull();
      expect(await insertHeld(q, { position: 3, shape: 'other' })).toBe('heldMessages_shape_check');
      expect(await insertHeld(q, { position: 3, blocks: JSON.stringify({}) })).toBe(
        'heldMessages_blocks_check',
      );
      expect(await insertHeld(q, { position: 3, userId: fixture.other })).toBe(
        'heldMessages_session_fkey',
      );
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [fixture.session]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "heldMessages" WHERE "sessionId" = $1`, [
          fixture.session,
        ]),
      ).toBe(0);
    });
  },

  // Bug caught: a down that fails, or leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'heldMessages'`,
      ),
    ).toBe(0);
  },
};

export default step;
