import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 118 (sessionImages.source forward, forwardedFromImageId, forwardedBySessionId,
 * forwardedByAgentName), over an agent's image and a user's image from before it. High tier
 * (migration; data integrity): an existing image keeps every value and has no sender, a forward
 * must name its sender's session and agent, no other kind may carry sender fields, a forward has no
 * path, deleting the original keeps the copy with its link cleared, and deleting the sender's
 * session (no key on it) leaves the tag. The up redefines migration 88's source check, which is
 * the one declaration; the down deletes the forward rows, shown by beforeDown and afterDown (the
 * chain judges ups only, so no rowLoss).
 */

const fixture = { owner: 0, session: '', receiver: '', agentImage: '', userImage: '' };

const INSERT = `INSERT INTO "sessionImages"
  ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data",
   "forwardedFromImageId", "forwardedBySessionId", "forwardedByAgentName")
  VALUES ($1, $2, $3, $4, 'a.png', 'image/png', 2, 1, 1, $5, $6, $7, $8, $9)`;

// An image as migration 88 stored it, before the sender columns exist.
const BEFORE = `INSERT INTO "sessionImages"
  ("id", "sessionId", "userId", "source", "name", "mime", "bytes", "width", "height", "path", "data")
  VALUES ($1, $2, $3, $4, 'a.png', 'image/png', 2, 1, 1, $5, $6)`;

const two = Buffer.from([1, 2]);

const step: Step = {
  declares: {
    indexes: {
      'sessionImages.sessionImages_unsent': 'also covers an unsent forward, for the sweep',
    },
    constraints: {
      'sessionImages.sessionImages_source_check': 'gains the forward source, which has no path',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'forwards');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.receiver = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.agentImage = crypto.randomUUID();
    fixture.userImage = crypto.randomUUID();
    const args = [fixture.session, fixture.owner];
    await db.rows(BEFORE, [fixture.agentImage, ...args, 'agent', 'shot.png', two]);
    await db.rows(BEFORE, [fixture.userImage, ...args, 'user', null, two]);
  },

  // Bug caught: an existing image given a sender or changed; a forward accepted with no sender
  // session or agent name, with a path, or as a `user` or `agent` image carrying sender fields; a
  // delete of the original blocked or taking the copy with it; a sender's session delete taking
  // the tag; a forward copy given to a session of another user.
  afterUp: async (db) => {
    const { owner, session, receiver, agentImage, userImage } = fixture;
    const senderOf = `SELECT "source", "path", "forwardedFromImageId" AS "from",
      "forwardedBySessionId" AS "by", "forwardedByAgentName" AS "name"
      FROM "sessionImages" WHERE "id" = $1`;
    expect(await db.one(senderOf, [agentImage])).toEqual({
      source: 'agent',
      path: 'shot.png',
      from: null,
      by: null,
      name: null,
    });
    expect(await db.one(senderOf, [userImage])).toMatchObject({ source: 'user', by: null });
    await db.probe(async (q) => {
      const copy = crypto.randomUUID();
      const forward = async (
        path: string | null,
        by: string | null,
        name: string | null,
      ): Promise<string | null> =>
        q.refusal(INSERT, [copy, receiver, owner, 'forward', path, two, agentImage, by, name]);
      expect(await forward(null, session, 'Tester')).toBeNull();
      expect(await forward(null, null, 'Tester')).toBe('sessionImages_forward_check');
      expect(await forward(null, session, null)).toBe('sessionImages_forward_check');
      expect(await forward('shot.png', session, 'Tester')).toBe('sessionImages_source_check');
      for (const source of ['user', 'agent'] as const) {
        const path = source === 'agent' ? 'x.png' : null;
        expect(
          await q.refusal(INSERT, [
            crypto.randomUUID(),
            session,
            owner,
            source,
            path,
            two,
            null,
            session,
            'T',
          ]),
        ).toBe('sessionImages_forward_check');
        expect(
          await q.refusal(INSERT, [
            crypto.randomUUID(),
            session,
            owner,
            source,
            path,
            two,
            agentImage,
            null,
            null,
          ]),
        ).toBe('sessionImages_forward_check');
      }
      // the original goes, the copy stays with its link cleared
      await q.rows(`DELETE FROM "sessionImages" WHERE "id" = $1`, [agentImage]);
      expect(await q.one(senderOf, [copy])).toMatchObject({
        source: 'forward',
        from: null,
        by: session,
        name: 'Tester',
      });
      // the sender's session goes: no key on the tag, so it stays
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.one(senderOf, [copy])).toMatchObject({ by: session, name: 'Tester' });
    });
  },

  beforeDown: async (db) => {
    const { owner, session, receiver, userImage } = fixture;
    await db.rows(INSERT, [
      crypto.randomUUID(),
      receiver,
      owner,
      'forward',
      null,
      two,
      userImage,
      session,
      'Tester',
    ]);
  },

  // Bug caught: a down that leaves a forward row (the old check would then refuse it), a column or
  // the new check behind, or that loses an image that is not a forward.
  afterDown: async (db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessionImages" WHERE "id" = $1`, [
        fixture.userImage,
      ]),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
          WHERE "table_name" = 'sessionImages' AND "column_name" LIKE 'forwarded%'`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessionImages" WHERE "source" = 'forward'`),
    ).toBe(0);
  },
};

export default step;
