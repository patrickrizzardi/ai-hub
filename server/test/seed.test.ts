import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import type { ScratchDatabase } from './harness';
import { startScratchDatabase } from './harness';

/*
 * `bun run seed` (database/seed.ts) on a migrated scratch database. Run with the compose stack up:
 * see harness.ts.
 */

let db: ScratchDatabase;
let seed: typeof import('../database/seed').seed;

const count = async (sql: string): Promise<number> => {
  const [row] = await db.sequelize.query<{ n: number }>(sql, { type: QueryTypes.SELECT });
  return row?.n ?? -1;
};

beforeAll(async () => {
  db = await startScratchDatabase();
  const { migrate } = await import('../database/migrate');
  await migrate();
  ({ seed } = await import('../database/seed'));
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('the seed', () => {
  // Medium tier. Bug caught: a second run (every deploy runs it) adding a second user or account
  // or failing on the first, an insert that leaves the id sequence behind so the next user made
  // the ordinary way collides with the seeded id, or the stub user's account missing so every
  // session fails with "You have no Claude account set up".
  test('creates the stub user and its account once, however often it runs', async () => {
    expect(await seed('7')).toEqual({ userCreated: true, accountCreated: true });
    expect(await seed('7')).toEqual({ userCreated: false, accountCreated: false });
    expect(await count(`SELECT count(*)::int AS n FROM "users" WHERE "id" = 7`)).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM "accounts" WHERE "userId" = 7`)).toBe(1);
    expect(
      await count(
        `SELECT count(*)::int AS n FROM "users" WHERE "createdAt" IS NOT NULL AND "updatedAt" IS NOT NULL`,
      ),
    ).toBe(1);

    const { default: User } = await import('../database/models/User');
    const next = await User.create({ email: 'next@test.local', password: 'unused', name: 'Next' });
    expect(next.id).toBeGreaterThan(7);
  });

  // Medium tier. Bug caught: a missing or malformed AUTH_STUB_USER_ID creating some other user (a
  // default, NaN, a fraction) in a database where the hub itself would answer 401 to everything.
  test.each([undefined, '', 'abc', '0', '-3', '1.5'])(
    'creates nothing and says why when AUTH_STUB_USER_ID is %p',
    async (raw) => {
      const before = await count(`SELECT count(*)::int AS n FROM "users"`);
      await expect(seed(raw)).rejects.toThrow('AUTH_STUB_USER_ID must be set to a positive whole');
      expect(await count(`SELECT count(*)::int AS n FROM "users"`)).toBe(before);
    },
  );
});
