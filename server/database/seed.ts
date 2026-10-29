import { QueryTypes } from 'sequelize';
import { sequelize } from './models';
import { withMigrationLock } from './migration-utils';

/*
 * The rows a fresh database needs before the hub can act: the `users` row and the `accounts` row
 * of the user every request acts as until real login exists (AUTH_STUB_USER_ID, see
 * transport/hooks/auth.ts). Run it after the migrations: `bun run seed`.
 *
 * Safe to run any number of times: a user and an account that exist are left as they are, so a
 * second run changes nothing, and it never overwrites a user that has been edited. It fails
 * closed: with AUTH_STUB_USER_ID unset or not a positive whole number it creates nothing, as the
 * hub itself answers 401 to everything then, rather than guessing a user.
 *
 * The account's token is empty on purpose. Agents run on the CLAUDE_CODE_OAUTH_TOKEN of the hub's
 * environment (modules/sessions/account.ts only needs the row), and the column is kept for the
 * per-account tokens the encrypted secrets store will hold; the environment's token is never
 * copied into the database in plain text.
 */

// The same rule as hooks/auth.ts, which cannot be shared: it reads the environment once, at import.
export const parseUserId = (raw: string | undefined): number => {
  const userId = Number(raw);
  if (raw === undefined || raw.trim() === '' || !Number.isSafeInteger(userId) || userId < 1) {
    throw new Error(
      'AUTH_STUB_USER_ID must be set to a positive whole number: the seed will not guess which user to create',
    );
  }
  return userId;
};

export interface SeedResult {
  userCreated: boolean;
  accountCreated: boolean;
}

export const seed = async (rawUserId: string | undefined): Promise<SeedResult> => {
  const userId = parseUserId(rawUserId);
  return withMigrationLock(async () => {
    // createdAt and updatedAt are written explicitly: the tables' defaults are Sequelize's, not the
    // database's, so a plain INSERT would fail on them
    const users = await sequelize.query<{ id: number }>(
      `INSERT INTO "users" ("id", "email", "password", "name", "createdAt", "updatedAt")
       VALUES (:userId, :email, :password, 'Owner', now(), now())
       ON CONFLICT ("id") DO NOTHING
       RETURNING "id"`,
      {
        replacements: {
          userId,
          email: `user-${userId}@hub.local`,
          // no login exists yet; a random string that is no hash of anything, so it opens nothing
          password: `unusable-${crypto.randomUUID()}`,
        },
        type: QueryTypes.SELECT,
      },
    );
    const userCreated = users.length > 0;
    if (userCreated) {
      // An insert with an explicit id leaves the id sequence where it was, and the next user
      // created the ordinary way would take this id and fail. nextval returns a value past every
      // id the sequence ever gave out, so setval to the larger of it and the seeded id never moves
      // the sequence backwards.
      await sequelize.query(
        `SELECT setval(seq, GREATEST(nextval(seq), :userId))
         FROM (SELECT pg_get_serial_sequence('"users"', 'id') AS seq) AS sequence`,
        { replacements: { userId }, type: QueryTypes.SELECT },
      );
    }
    const accounts = await sequelize.query<{ id: number }>(
      `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
       SELECT :userId, '', now(), now(), now()
       WHERE NOT EXISTS (SELECT 1 FROM "accounts" WHERE "userId" = :userId)
       RETURNING "id"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    const accountCreated = accounts.length > 0;
    console.log(userCreated ? `Created user ${userId}` : `User ${userId} exists`);
    console.log(accountCreated ? `Created an account for user ${userId}` : 'The account exists');
    return { userCreated, accountCreated };
  });
};

if (import.meta.main) {
  const rawUserId = Bun.env['AUTH_STUB_USER_ID'];
  try {
    parseUserId(rawUserId);
  } catch (error) {
    // before anything touched the database: exiting here, not closing the pool the models opened a
    // connection check on, keeps that check from logging a second, confusing error
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  try {
    await seed(rawUserId);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}
