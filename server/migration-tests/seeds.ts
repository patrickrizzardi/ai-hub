import type { Queries } from './db';

/*
 * The rows most steps start from, written with the columns these tables have had since they were
 * made, so they work at any point of the chain from migration 5 (agents) on. Every user gets an
 * email of its own: the chain holds every step's users in one database.
 */

export const newUser = async (db: Queries, name = 'u'): Promise<number> =>
  db.id(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ($1, 'x', $2, now(), now())`,
    [`${crypto.randomUUID()}@test.local`, name],
  );

// Before migration 67 an account has a token column, '' on every row as the hub wrote it (67's up
// refuses a non-empty one); from it on, a name (unique per user) instead.
export const newAccount = async (db: Queries, userId: number): Promise<number> => {
  const named =
    (await db.count(
      `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
        WHERE "table_name" = 'accounts' AND "column_name" = 'name'`,
    )) === 1;
  return named
    ? db.id(
        `INSERT INTO "accounts" ("userId", "name", "weeklyReset", "createdAt", "updatedAt")
         VALUES ($1, $2, now(), now(), now())`,
        [userId, `Claude ${crypto.randomUUID()}`],
      )
    : db.id(
        `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
         VALUES ($1, '', now(), now(), now())`,
        [userId],
      );
};

export const newAgent = async (db: Queries, userId: number, name = 'a'): Promise<number> =>
  db.id(
    `INSERT INTO "agents" ("userId", "name", "definition", "defaultModel", "defaultEffort",
       "createdAt", "updatedAt")
     VALUES ($1, $2, '', 'haiku', 'low', now(), now())`,
    [userId, name],
  );

// A session with an owner (sessions have had userId since migration 17).
export const newSession = async (
  db: Queries,
  { accountId, userId }: { accountId: number; userId: number },
): Promise<string> => {
  const id = crypto.randomUUID();
  await db.rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [id, accountId, userId],
  );
  return id;
};

// An agent and its seat on the org chart (migration 35 on); returns [seat, agent].
export const newSeat = async (
  db: Queries,
  userId: number,
  name: string,
): Promise<[seat: number, agent: number]> => {
  const agent = await newAgent(db, userId, name);
  const seat = await db.id(`INSERT INTO "orgSeats" ("userId", "agentId") VALUES ($1, $2)`, [
    userId,
    agent,
  ]);
  return [seat, agent];
};
