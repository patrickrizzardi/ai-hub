import { expect, test } from 'bun:test';
import { withAdmin } from '../database/admin';
import { dropRun, newRunId, scratchName } from './template-database';

const namedUnder = (runId: string | null): string => {
  if (runId === null) delete Bun.env['HUB_TEST_RUN_ID'];
  else Bun.env['HUB_TEST_RUN_ID'] = runId;
  return scratchName();
};

const existing = async (
  view: 'pg_database' | 'pg_roles',
  names: Array<string>,
): Promise<Array<string>> =>
  withAdmin(async (client) => {
    const { rows } = await client.query<{ name: string }>(
      `SELECT ${view === 'pg_database' ? 'datname' : 'rolname'} AS name FROM ${view} WHERE ${view === 'pg_database' ? 'datname' : 'rolname'} = ANY($1) ORDER BY 1`,
      [names],
    );
    return rows.map(({ name }) => name);
  });

// Catches (High tier, data cleanup): the end-of-run drop leaving a database or role of its run
// behind (the leftovers that slowed the project's Postgres), or taking another run's, or a file
// run alone's, on the same Postgres. One database only: each DROP DATABASE forces a checkpoint,
// which under load is most of a test's 2.5 seconds; the other runs' names are roles, which the
// same selection reads and which drop at once.
test("dropRun drops this run's database and roles, derived names included, and no other's", async () => {
  const original = Bun.env['HUB_TEST_RUN_ID'];
  const runId = newRunId();
  const database = `${namedUnder(runId)}_b`;
  const role = namedUnder(runId);
  const otherRun = namedUnder(newRunId());
  const noRun = namedUnder(null);
  try {
    await withAdmin(async (client) => {
      await client.query(`CREATE DATABASE "${database}"`);
      for (const name of [role, otherRun, noRun]) await client.query(`CREATE ROLE "${name}"`);
    });

    const dropped = await dropRun(runId);

    expect(dropped).toBe(1);
    expect(await existing('pg_database', [database])).toEqual([]);
    expect(await existing('pg_roles', [role, otherRun, noRun])).toEqual([otherRun, noRun].sort());
  } finally {
    await withAdmin(async (client) => {
      for (const name of [otherRun, noRun]) await client.query(`DROP ROLE IF EXISTS "${name}"`);
    });
    if (original === undefined) delete Bun.env['HUB_TEST_RUN_ID'];
    else Bun.env['HUB_TEST_RUN_ID'] = original;
  }
});
