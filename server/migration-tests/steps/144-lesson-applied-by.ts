import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 144 (which agent marked a lesson applied: appliedByAgentId), over an approved lesson
 * from before it. High tier (migration; data integrity): the key keeps a lesson from naming
 * another user's agent, the check keeps an agent from being recorded on a lesson that is not
 * applied, and a deleted agent must leave the lesson in place. A pure add: no row is lost or
 * rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { owner: 0, other: 0, lesson: 0, mine: 0, theirs: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.mine = await newAgent(db, fixture.owner, 'Applier');
    fixture.theirs = await newAgent(db, fixture.other, 'Theirs');
    fixture.lesson = await db.id(
      `INSERT INTO "lessons" ("userId", "class", "cause", "appliesWhen", "changeTargetKind",
         "changeTarget", "endState", "status", "reviewedByKind")
       VALUES ($1, 'c', 'c', 'w', 'rule', 't', 'e', 'approved', 'owner')`,
      [fixture.owner],
    );
  },

  // Bug caught: a default that makes an old lesson read as marked by an agent, an agent of another
  // user recorded as the one who applied, an agent recorded on a lesson not applied, or an agent's
  // delete that takes the lesson with it.
  afterUp: async (db) => {
    const { lesson, mine, theirs } = fixture;
    const read = `SELECT "appliedByAgentId", "status" FROM "lessons" WHERE "id" = $1`;
    expect(await db.rows(read, [lesson])).toEqual([{ appliedByAgentId: null, status: 'approved' }]);
    const mark = `UPDATE "lessons" SET "appliedByAgentId" = $2, "status" = $3 WHERE "id" = $1`;
    await db.probe(async (q) => {
      expect(await q.refusal(mark, [lesson, theirs, 'applied'])).toBe('lessons_appliedBy_fkey');
      expect(await q.refusal(mark, [lesson, mine, 'approved'])).toBe('lessons_appliedBy_check');
      expect(await q.refusal(mark, [lesson, mine, 'applied'])).toBeNull();
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [mine]);
      expect(await q.rows(read, [lesson])).toEqual([{ appliedByAgentId: null, status: 'applied' }]);
    });
  },

  // Bug caught: a rollback that leaves the column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'lessons' AND column_name = 'appliedByAgentId'`,
      ),
    ).toBe(0);
  },
};

export default step;
