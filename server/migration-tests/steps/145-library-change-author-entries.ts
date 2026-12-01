import { expect } from 'bun:test';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 145 (libraryChangeAuthors."entry"), over a pending rule update with two authors, a
 * pending rule delete and a pending git action. High tier (migration; it backfills what a later
 * replace rebuilds a card from). A pure add plus a backfill: no row is lost or rewritten, which the
 * chain's judgement of the up shows with no declaration here. The down drops the column only.
 */

const fixture = { user: 0, agent: 0, update: 0, remove: 0, git: 0 };

const OLD_RULE = {
  name: 'Style',
  description: 'How to write',
  content: 'Be brief.',
  trigger: { by: 'ALWAYS' },
  roleIds: [],
};
const NEW_RULE = { ...OLD_RULE, content: 'Be brief and kind.' };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.agent = await newAgent(db, fixture.user, 'Writer');
    const change = async (
      kind: string,
      operation: string,
      base: object | null,
      proposed: object,
    ): Promise<number> => {
      const id = await db.id(
        `INSERT INTO "libraryChanges" ("userId", "proposerAgentId", "kind", "operation", "targetId", "base", "proposed", "reason")
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'seeded')`,
        [
          fixture.user,
          fixture.agent,
          kind,
          operation,
          operation === 'create' ? null : 1,
          base === null ? null : JSON.stringify(base),
          JSON.stringify(proposed),
        ],
      );
      // two authors on each card: the schema before this migration has no backfill for a seeded row
      await db.rows(
        `INSERT INTO "libraryChangeAuthors" ("userId", "changeId", "proposerAgentId", "reason")
         VALUES ($1, $2, $3, 'first author'), ($1, $2, $3, 'second author')`,
        [fixture.user, id, fixture.agent],
      );
      return id;
    };
    fixture.update = await change('rule', 'update', OLD_RULE, NEW_RULE);
    fixture.remove = await change('rule', 'delete', OLD_RULE, OLD_RULE);
    fixture.git = await change('git', 'create', null, { name: 'merge' });
  },

  // Bug caught (data integrity): an author row of a merging card left with no entry (a later replace
  // could not rebuild the card), an entry that is not the card's own base and proposed, or an
  // entry made for a delete or a git action, which are never rebuilt.
  afterUp: async (db) => {
    const entries = await db.rows(
      `SELECT "changeId", "entry" FROM "libraryChangeAuthors" WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.user],
    );
    const byCard = (changeId: number): Array<unknown> =>
      entries.filter((row) => row['changeId'] === changeId).map((row) => row['entry']);
    expect(byCard(fixture.update)).toEqual([
      { base: OLD_RULE, proposed: NEW_RULE, given: null },
      { base: OLD_RULE, proposed: NEW_RULE, given: null },
    ]);
    expect(byCard(fixture.remove)).toEqual([null, null]);
    expect(byCard(fixture.git)).toEqual([null, null]);
  },

  // Bug caught: a down that leaves the column, or deletes authors with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'libraryChangeAuthors' AND column_name = 'entry'`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*) AS n FROM "libraryChangeAuthors" WHERE "userId" = $1`, [
        fixture.user,
      ]),
    ).toBe(6);
  },
};

export default step;
