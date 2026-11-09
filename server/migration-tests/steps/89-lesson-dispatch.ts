import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 89 (where a lesson was sent: dispatchedSessionId, dispatchedAt), over a lesson from
 * before it. High tier (migration; data integrity): the key keeps a lesson from naming another
 * user's session, the check keeps a session id from standing without its time, and a deleted session
 * must leave the lesson in place and still sent. A pure add: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here.
 */

const fixture = { owner: 0, other: 0, lesson: 0, mine: '', theirs: '' };

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.mine = await newSession(db, {
      accountId: await newAccount(db, fixture.owner),
      userId: fixture.owner,
    });
    fixture.theirs = await newSession(db, {
      accountId: await newAccount(db, fixture.other),
      userId: fixture.other,
    });
    fixture.lesson = await db.id(
      `INSERT INTO "lessons" ("userId", "class", "cause", "appliesWhen", "changeTargetKind",
         "changeTarget", "endState")
       VALUES ($1, 'c', 'c', 'w', 'rule', 't', 'e')`,
      [fixture.owner],
    );
  },

  // Bug caught: a default that makes an old lesson read as sent (it could never be sent then), a
  // lesson sent to another user's session, a session id stored with no time, or a session's delete
  // that takes the lesson with it or clears when it was sent.
  afterUp: async (db) => {
    const { lesson, mine, theirs } = fixture;
    const read = `SELECT "dispatchedSessionId", "dispatchedAt" IS NOT NULL AS "sent" FROM "lessons"
                   WHERE "id" = $1`;
    expect(await db.rows(read, [lesson])).toEqual([{ dispatchedSessionId: null, sent: false }]);
    const send = `UPDATE "lessons" SET "dispatchedSessionId" = $2, "dispatchedAt" = $3
                   WHERE "id" = $1`;
    await db.probe(async (q) => {
      expect(await q.refusal(send, [lesson, theirs, new Date()])).toBe(
        'lessons_dispatchedSession_fkey',
      );
      expect(await q.refusal(send, [lesson, mine, null])).toBe('lessons_dispatched_check');
      expect(await q.refusal(send, [lesson, mine, new Date()])).toBeNull();
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [mine]);
      expect(await q.rows(read, [lesson])).toEqual([{ dispatchedSessionId: null, sent: true }]);
    });
  },

  // Bug caught: a rollback that leaves a column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'lessons' AND column_name IN ('dispatchedSessionId', 'dispatchedAt')`,
      ),
    ).toBe(0);
  },
};

export default step;
