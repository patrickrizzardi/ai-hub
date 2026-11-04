import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 67 (tasks.planSessionId), over two users who each have a planning session and cards
 * from before it. High tier: the column decides which cards a planning session may cancel along
 * with its plan (data integrity), so the backfill must link a card to the session whose stored O1
 * or O12 answer names it and to no other, and the key must keep a card off another user's session.
 * Adds a column, a key and an index, so it declares nothing.
 */

interface World {
  user: number;
  session: number;
  overlapCard: number;
  commandCard: number;
  intentCard: number;
  strayCard: number;
}

const blank: World = {
  user: 0,
  session: 0,
  overlapCard: 0,
  commandCard: 0,
  intentCard: 0,
  strayCard: 0,
};
const fixture: { owner: World; stranger: World; odd: Array<number> } = {
  owner: { ...blank },
  stranger: { ...blank },
  odd: [],
};

const answerRow = async (
  db: Db,
  world: Pick<World, 'user' | 'session'>,
  questionKey: string,
  answer: Record<string, unknown> | null,
): Promise<void> => {
  await db.rows(
    `INSERT INTO "planAnswers" ("planSessionId", "userId", "questionKey", "answer", "status")
     VALUES ($1, $2, $3, $4, $5)`,
    [
      world.session,
      world.user,
      questionKey,
      answer === null ? null : JSON.stringify(answer),
      answer === null ? 'deferred' : 'answered',
    ],
  );
};

// Sessions whose stored task ids are not whole numbers naming a card: a string, a fraction, a
// number past BIGINT, no answer body, and the id of a card that is gone.
const oddSessions = async (db: Db, user: number, target: number): Promise<Array<number>> => {
  const make = async (): Promise<Pick<World, 'user' | 'session'>> => ({
    user,
    session: await db.id(`INSERT INTO "planSessions" ("userId", "sequence") VALUES ($1, 'rapid')`, [
      user,
    ]),
  });
  const first = await make();
  const second = await make();
  const third = await make();
  await answerRow(db, first, 'O1', { taskId: String(target) });
  await answerRow(db, first, 'O12', { taskId: 1e30 });
  await answerRow(db, second, 'O1', { taskId: target + 0.5 });
  await answerRow(db, second, 'O12', null);
  await answerRow(db, third, 'O1', { taskId: target + 1_000_000 });
  return [first.session, second.session, third.session];
};

const newWorld = async (db: Db, name: string): Promise<World> => {
  const user = await newUser(db, name);
  const session = await db.id(
    `INSERT INTO "planSessions" ("userId", "sequence") VALUES ($1, 'rapid')`,
    [user],
  );
  const card = async (title: string): Promise<number> =>
    db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, $2)`, [user, title]);
  const world: World = {
    user,
    session,
    overlapCard: await card('Confirm overlap calls'),
    commandCard: await card('Confirm stop rules'),
    intentCard: await card('Approve intent'),
    strayCard: await card('Someone else'),
  };
  await answerRow(db, world, 'O1', { calls: [], confirmBy: 'lead', taskId: world.overlapCard });
  await answerRow(db, world, 'O12', { proposedStopRules: [], taskId: world.commandCard });
  await answerRow(db, world, 'R3', { proposal: 'x', taskId: world.intentCard });
  return world;
};

const filedBy = async (db: Queries, ids: ReadonlyArray<number>): Promise<Array<number | null>> =>
  (
    await db.rows(`SELECT "planSessionId" FROM "tasks" WHERE "id" = ANY($1) ORDER BY "id"`, [ids])
  ).map((row) => (row['planSessionId'] === null ? null : Number(row['planSessionId'])));

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newWorld(db, 'owner');
    fixture.stranger = await newWorld(db, 'stranger');
    fixture.odd = await oddSessions(db, fixture.owner.user, fixture.owner.strayCard);
    // the stranger's stop-rules answer names the owner's stray card: another user's answer must not claim it
    await db.rows(
      `UPDATE "planAnswers" SET "answer" = $1 WHERE "planSessionId" = $2 AND "questionKey" = 'O12'`,
      [JSON.stringify({ taskId: fixture.owner.strayCard }), fixture.stranger.session],
    );
  },

  // Bug caught: a backfill that casts the stored task id to BIGINT, which aborts the up on a stored
  // number no BIGINT holds and reads a fraction as a card; a session open when this deploys that cannot cancel its own plan on abandon because
  // its filed cards read as someone else's; a card claimed by another user's session, or by a
  // session through R3 (a card with no plan), which would have its plan cancelled under it; the key
  // letting a card name another user's session; a deleted session taking its cards with it.
  afterUp: async (db) => {
    const { owner, stranger } = fixture;
    expect(await filedBy(db, [owner.overlapCard, owner.commandCard])).toEqual([
      owner.session,
      owner.session,
    ]);
    expect(await filedBy(db, [owner.intentCard, owner.strayCard])).toEqual([null, null]);
    // a string, a fraction, a number past BIGINT, no body and a vanished card stamp nothing (and
    // the up did not abort on the number that no BIGINT holds)
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "tasks" WHERE "planSessionId" = ANY($1)`, [
        fixture.odd,
      ]),
    ).toBe(0);
    expect(await filedBy(db, [stranger.overlapCard, stranger.commandCard])).toEqual([
      stranger.session,
      null,
    ]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "tasks" SET "planSessionId" = $1 WHERE "id" = $2`, [
          stranger.session,
          owner.strayCard,
        ]),
      ).toBe('tasks_planSession_fkey');
      expect(
        await q.refusal(`UPDATE "tasks" SET "planSessionId" = $1 WHERE "id" = $2`, [
          owner.session,
          owner.strayCard,
        ]),
      ).toBeNull();
      await q.rows(`DELETE FROM "planSessions" WHERE "id" = $1`, [owner.session]);
      expect(await filedBy(q, [owner.overlapCard, owner.strayCard])).toEqual([null, null]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "tasks" WHERE "userId" = $1`, [owner.user]),
      ).toBe(4);
    });
  },

  // Bug caught: a rollback that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'tasks' AND column_name = 'planSessionId'`,
      ),
    ).toBe(0);
  },
};

export default step;
