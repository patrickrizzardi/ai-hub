import { expect, test } from 'bun:test';
import { withAdmin } from '../database/admin';
import { dropRun, newRunId, scratchName } from './template-database';

const namedUnder = (runId: string | null): string => {
  if (runId === null) delete Bun.env['HUB_TEST_RUN_ID'];
  else Bun.env['HUB_TEST_RUN_ID'] = runId;
  return scratchName();
};

const rolesNamed = async (names: Array<string>): Promise<Array<string>> =>
  withAdmin(async (client) => {
    const { rows } = await client.query<{ rolname: string }>(
      'SELECT rolname FROM pg_roles WHERE rolname = ANY($1)',
      [names],
    );
    return rows.map(({ rolname }) => rolname).sort();
  });

// Catches (High tier, data cleanup): the end-of-run drop leaving a scratch name of its run behind
// (the leftovers that slowed the project's Postgres), or taking another run's, or a file run
// alone's, on the same Postgres. Roles stand in for databases: both go through one selection
// (namesOfRun), and a DROP DATABASE forces a checkpoint, which under the full suite's load costs
// more than a test's 2.5 seconds. The databases' drop is proved by the full run, whose runner
// prints how many it dropped.
test("dropRun drops this run's scratch names, derived ones included, and no other's", async () => {
  const original = Bun.env['HUB_TEST_RUN_ID'];
  const runId = newRunId();
  const own = namedUnder(runId);
  const ownDerived = `${namedUnder(runId)}_b`;
  const otherRun = namedUnder(newRunId());
  const noRun = namedUnder(null);
  try {
    await withAdmin(async (client) => {
      for (const name of [own, ownDerived, otherRun, noRun]) {
        await client.query(`CREATE ROLE "${name}"`);
      }
    });

    await dropRun(runId);

    expect(await rolesNamed([own, ownDerived, otherRun, noRun])).toEqual([otherRun, noRun].sort());
  } finally {
    await withAdmin(async (client) => {
      for (const name of [otherRun, noRun]) await client.query(`DROP ROLE IF EXISTS "${name}"`);
    });
    if (original === undefined) delete Bun.env['HUB_TEST_RUN_ID'];
    else Bun.env['HUB_TEST_RUN_ID'] = original;
  }
});
