import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * The Lessons page's links over a lesson from before them. High tier (migration; data integrity):
 * an old lesson must read as tied to nothing, the item columns must be both set or both null with a
 * real kind and a place of 1 or more, a card key must not name another user's card, the stored
 * earlier status must sit only on an archived lesson, and a deleted card must leave the lesson. A
 * pure add: no row is lost or rewritten, which the chain's judgement of the up shows with no
 * declaration here.
 */

const fixture = { owner: 0, other: 0, lesson: 0, myCard: 0, theirCard: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    fixture.lesson = await db.id(
      `INSERT INTO "lessons" ("userId", "class", "cause", "appliesWhen", "changeTargetKind",
         "changeTarget", "endState", "status", "reviewedByKind")
       VALUES ($1, 'c', 'c', 'w', 'rule', 't', 'e', 'approved', 'owner')`,
      [fixture.owner],
    );
    fixture.myCard = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Mine')`, [
      fixture.owner,
    ]);
    fixture.theirCard = await db.id(
      `INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Theirs')`,
      [fixture.other],
    );
  },

  // Bug caught: a default that ties an old lesson to an item, a card or an earlier status; an item
  // with a kind and no place (a NULL comparison passes a CHECK); a card of another user; an earlier
  // status on a lesson that is not archived; a deleted card that takes the lesson with it.
  afterUp: async (db) => {
    const { lesson, myCard, theirCard } = fixture;
    expect(
      await db.rows(
        `SELECT "aarItemKind", "aarItemNumber", "cardTaskId", "rejectedFromStatus", "rejectedFromReason"
           FROM "lessons" WHERE "id" = $1`,
        [lesson],
      ),
    ).toEqual([
      {
        aarItemKind: null,
        aarItemNumber: null,
        cardTaskId: null,
        rejectedFromStatus: null,
        rejectedFromReason: null,
      },
    ]);
    const item = `UPDATE "lessons" SET "aarItemKind" = $2, "aarItemNumber" = $3 WHERE "id" = $1`;
    const card = `UPDATE "lessons" SET "cardTaskId" = $2 WHERE "id" = $1`;
    const rejected = `UPDATE "lessons" SET "status" = $2, "rejectedFromStatus" = $3, "rejectedFromReason" = $4 WHERE "id" = $1`;
    await db.probe(async (q) => {
      expect(await q.refusal(item, [lesson, 'cause', null])).toBe('lessons_aarItem_check');
      expect(await q.refusal(item, [lesson, null, 2])).toBe('lessons_aarItem_check');
      expect(await q.refusal(item, [lesson, 'cause', 0])).toBe('lessons_aarItem_check');
      expect(await q.refusal(item, [lesson, 'lesson', 1])).toBe('lessons_aarItem_check');
      expect(await q.refusal(item, [lesson, 'wentRight', 2])).toBeNull();
      expect(await q.refusal(card, [lesson, theirCard])).toBe('lessons_cardTask_fkey');
      expect(await q.refusal(card, [lesson, myCard])).toBeNull();
      await q.rows(`DELETE FROM "tasks" WHERE "id" = $1`, [myCard]);
      expect(await q.rows(`SELECT "cardTaskId" FROM "lessons" WHERE "id" = $1`, [lesson])).toEqual([
        { cardTaskId: null },
      ]);
      expect(await q.refusal(rejected, [lesson, 'approved', 'parked', 'why'])).toBe(
        'lessons_rejectedFrom_check',
      );
      expect(await q.refusal(rejected, [lesson, 'archived', null, 'why'])).toBe(
        'lessons_rejectedFrom_check',
      );
      expect(await q.refusal(rejected, [lesson, 'archived', 'applied', null])).toBe(
        'lessons_rejectedFrom_check',
      );
      expect(await q.refusal(rejected, [lesson, 'archived', 'parked', 'why'])).toBeNull();
    });
  },

  // Bug caught: a rollback that leaves a column behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE (table_name = 'lessons' AND column_name IN
                   ('aarItemKind', 'aarItemNumber', 'cardTaskId', 'rejectedFromStatus', 'rejectedFromReason'))
             OR (table_name = 'boardPlans' AND column_name = 'aarSkippedAt')`,
      ),
    ).toBe(0);
  },
};

export default step;
