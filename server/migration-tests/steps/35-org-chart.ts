import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAgent, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 35 (orgSeats, orgLines), over two users. High tier also for the rows authorization
 * reads.
 */

const fixture = { owner: 0, stranger: 0 };

const insertSeat = async (q: Queries, userId: number, agentId: number): Promise<number> =>
  q.id(`INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`, [userId, agentId]);

// A line row; true when the database refuses it.
const lineRefused = async (
  q: Queries,
  [from, to, kind]: [from: number, to: number, kind: string],
  { userId = fixture.owner, backBrief = false }: { userId?: number; backBrief?: boolean } = {},
): Promise<boolean> =>
  q.refused(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, from, to, kind, backBrief],
  );

// Compares, attempt by attempt, whether the database refused it with what it should have done; a
// mismatch names the attempt.
const settle = async (
  attempts: Array<[label: string, refused: boolean, attempt: () => Promise<boolean>]>,
): Promise<void> => {
  const got: Array<[string, boolean]> = [];
  for (const [label, , attempt] of attempts) got.push([label, await attempt()]);
  expect(got).toEqual(attempts.map(([label, refused]) => [label, refused]));
};

const tablesExist = async (q: Queries): Promise<boolean> => {
  const row = await q.one(
    `SELECT to_regclass('"orgSeats"') IS NOT NULL AS "s", to_regclass('"orgLines"') IS NOT NULL AS "l"`,
  );
  return row['s'] === true && row['l'] === true;
};

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
  },

  // Bug caught: a seat holding another user's agent, two seats for one agent, a cap of zero, a line
  // to itself, a line across users, the same line twice, a second delegate parent (while a second
  // consult line in stays legal), a back brief on a consult line, an unknown kind, or seats and
  // lines outliving their agent.
  afterUp: async (db) => {
    expect(await tablesExist(db)).toBe(true);
    await db.probe(async (q) => {
      const { owner, stranger } = fixture;
      const [chief, lead, worker, theirs, capped] = [
        await newAgent(q, owner, 'Chief'),
        await newAgent(q, owner, 'Lead'),
        await newAgent(q, owner, 'Worker'),
        await newAgent(q, stranger, 'Theirs'),
        await newAgent(q, owner, 'Capped'),
      ];
      const chiefSeat = await insertSeat(q, owner, chief);
      const leadSeat = await insertSeat(q, owner, lead);
      const workerSeat = await insertSeat(q, owner, worker);
      const theirSeat = await insertSeat(q, stranger, theirs);
      const seatSql = `INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`;
      await settle([
        [
          "another user's agent",
          true,
          async (): Promise<boolean> => q.refused(seatSql, [owner, theirs]),
        ],
        [
          'a cap of zero',
          true,
          async (): Promise<boolean> =>
            q.refused(
              `INSERT INTO "orgSeats" ("userId", "agentId", "maxRunning") VALUES ($1, $2, 0)`,
              [owner, capped],
            ),
        ],
        [
          'a second seat for one agent',
          true,
          async (): Promise<boolean> => q.refused(seatSql, [owner, chief]),
        ],
        [
          'a delegate line with a back brief',
          false,
          async (): Promise<boolean> =>
            lineRefused(q, [chiefSeat, leadSeat, 'delegate'], { backBrief: true }),
        ],
        [
          'a line to itself',
          true,
          async (): Promise<boolean> => lineRefused(q, [leadSeat, leadSeat, 'consult']),
        ],
        [
          'a line across users',
          true,
          async (): Promise<boolean> => lineRefused(q, [chiefSeat, theirSeat, 'delegate']),
        ],
        [
          "a line across users, as the other user's",
          true,
          async (): Promise<boolean> =>
            lineRefused(q, [chiefSeat, theirSeat, 'delegate'], { userId: stranger }),
        ],
        [
          'the same line twice',
          true,
          async (): Promise<boolean> => lineRefused(q, [chiefSeat, leadSeat, 'delegate']),
        ],
        [
          'a second delegate parent',
          true,
          async (): Promise<boolean> => lineRefused(q, [workerSeat, leadSeat, 'delegate']),
        ],
        [
          'a consult line in beside delegate parents',
          false,
          async (): Promise<boolean> => lineRefused(q, [workerSeat, leadSeat, 'consult']),
        ],
        [
          'a consult line beside its delegate line',
          false,
          async (): Promise<boolean> => lineRefused(q, [chiefSeat, leadSeat, 'consult']),
        ],
        [
          'a back brief on a consult line',
          true,
          async (): Promise<boolean> =>
            lineRefused(q, [leadSeat, workerSeat, 'consult'], { backBrief: true }),
        ],
        [
          'an unknown kind',
          true,
          async (): Promise<boolean> => lineRefused(q, [leadSeat, workerSeat, 'report']),
        ],
      ]);

      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [lead]);
      const count = async (table: string): Promise<number> =>
        q.count(`SELECT count(*)::int AS "n" FROM "${table}" WHERE "userId" = $1`, [owner]);
      expect([await count('orgLines'), await count('orgSeats')]).toEqual([0, 2]);
    });
  },

  // Bug caught: a rollback that leaves a table behind.
  afterDown: async (db) => {
    expect(await tablesExist(db)).toBe(false);
  },
};

export default step;
