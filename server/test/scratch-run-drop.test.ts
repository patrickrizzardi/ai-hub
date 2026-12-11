import { expect, test } from 'bun:test';
import type { Client } from 'pg';
import { withAdmin } from '../database/admin';
import { dropRun, dropScratchWhereFsyncOff, newRunId, scratchName } from './template-database';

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

test("High (data cleanup): dropRun leaving a scratch name of its run behind, or taking another run's or a file run alone's", async () => {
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

const fsyncReading = (
  fsync: 'on' | 'off',
): { statements: Array<string>; client: Pick<Client, 'query'> } => {
  const statements: Array<string> = [];
  const query = async (statement: string): Promise<{ rows: Array<{ fsync: string }> }> => {
    statements.push(statement);
    return { rows: [{ fsync }] };
  };
  return { statements, client: { query } as unknown as Pick<Client, 'query'> };
};

test.each([
  ['fsync off', 'off', scratchName(), true],
  ['fsync on', 'on', scratchName(), false],
  ['fsync off but the name is no scratch database', 'off', 'hub', false],
] as const)(
  "High (data cleanup): the end-of-file drop on %s, a durable server paying a checkpoint inside a hook, or the hub's own database dropped",
  async (_server, fsync, name, dropped) => {
    const { statements, client } = fsyncReading(fsync);

    await dropScratchWhereFsyncOff(client, name);

    expect(statements.filter((statement) => statement.startsWith('DROP DATABASE'))).toEqual(
      dropped ? [`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`] : [],
    );
  },
);

test('High (data cleanup): the end-of-file drop keeping a database on a durable server, or leaving it on a throwaway one, on the real server', async () => {
  const name = scratchName();
  const fsyncOff = await withAdmin(async (client) => {
    await client.query(`CREATE DATABASE "${name}"`);
    const { rows } = await client.query<{ fsync: string }>('SHOW fsync');
    await dropScratchWhereFsyncOff(client, name);
    return rows[0]?.fsync === 'off';
  });

  const stillThere = await withAdmin(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    return rows.length === 1;
  });

  expect(stillThere).toBe(!fsyncOff);
});
