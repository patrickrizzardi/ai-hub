import pg from 'pg';
import type { Sequelize } from 'sequelize';
import { adminQuery, serverConfig, withAdmin } from '../database/admin';
import { CHAIN_PREFIX, scratchName, sweepStatus } from '../database/rehearsal-guards';
import {
  captureRows,
  captureStructure,
  compareRows,
  dropRows,
  prepareSession,
  queryOn,
} from '../database/rehearsal-snapshot';
import type { Query } from '../database/rehearsal-snapshot';
import { judge } from '../database/rehearsal-verdict';
import type { Declarations, Verdict } from '../database/rehearsal-verdict';

/*
 * The chain test's scratch database (chain.migration.ts): hub_chain_<UTC time>_<random>, empty,
 * with the models pointed at it, and a second connection of its own (`audit`) on which every
 * migration's up is judged the way the rehearsal judges a pending one (judgeUp).
 *
 * stop() sends the DROP DATABASE and returns without waiting for it: every DROP DATABASE waits on
 * a forced checkpoint, which can take over a second while other stacks write, past the 1 s limit of
 * the afterAll that runs it. The drop finishes on the server whether or not the test process is
 * still there. One that never reached the server (the process killed first) is dropped by a later
 * run's start: startChainDatabase sends a drop for every hub_chain_ database whose time is more than
 * an hour old and that nobody is connected to (sweepStatus, the rehearsal's own age rule, so a run
 * starting beside another never drops the other's database), and reports a hub_chain_ name with no
 * readable time instead of touching it.
 */

const CHAIN_NAME = /^hub_chain_\d{8}_\d{6}_[a-z0-9]+$/;

// Sends DROP DATABASE `name` on a connection of its own and returns once it is sent.
const sendDrop = async (name: string, { force }: { force: boolean }): Promise<void> => {
  if (!CHAIN_NAME.test(name)) throw new Error(`Refusing to drop "${name}": not a chain database`);
  const client = new pg.Client({ ...serverConfig(), database: 'postgres' });
  await client.connect();
  const drop = async (): Promise<void> => {
    try {
      await client.query(`DROP DATABASE IF EXISTS "${name}"${force ? ' WITH (FORCE)' : ''}`);
    } finally {
      await client.end();
    }
  };
  // Started, not awaited (see the header): the query is on its way once this returns. A drop that
  // fails leaves the database to a later run's sweep, which is all a failure here can mean.
  drop().catch(() => undefined);
};

const sweepLeftovers = async (real: string): Promise<void> => {
  const { rows } = await withAdmin(async (admin) =>
    admin.query<{ datname: string; connections: number }>(
      `SELECT d."datname",
         (SELECT count(*)::int FROM "pg_stat_activity" AS a WHERE a."datname" = d."datname") AS "connections"
       FROM "pg_database" AS d WHERE starts_with(d."datname", $1)`,
      [CHAIN_PREFIX],
    ),
  );
  const now = new Date();
  await Promise.all(
    rows.map(async ({ datname, connections }) => {
      const status = sweepStatus(datname, real, now, CHAIN_PREFIX);
      if (status === 'unreadable') {
        console.warn(`Left alone: ${datname} carries the chain prefix but no readable time`);
      } else if (status === 'leftover' && connections === 0 && CHAIN_NAME.test(datname)) {
        await sendDrop(datname, { force: false });
      }
    }),
  );
};

export interface ChainDatabase {
  name: string;
  sequelize: Sequelize;
  audit: Query;
  stop: () => Promise<void>;
}

// Must run before anything imports the models, which read POSTGRES_DB once, at import.
export const startChainDatabase = async (): Promise<ChainDatabase> => {
  const real = Bun.env['POSTGRES_DB'] ?? 'hub';
  await sweepLeftovers(real);
  const name = scratchName(new Date(), CHAIN_PREFIX);
  if (!CHAIN_NAME.test(name) || name === real) {
    throw new Error(`Not a chain database name: ${name}`);
  }
  await adminQuery(`CREATE DATABASE "${name}"`);
  Bun.env['POSTGRES_DB'] = name;
  Bun.env['DB_POOL_MAX'] = '3';
  Bun.env['DB_POOL_MIN'] = '0';
  const { sequelize } = await import('../database/models');
  const auditClient = new pg.Client({ ...serverConfig(), database: name });
  const stop = async (): Promise<void> => {
    await auditClient.end().catch(() => undefined);
    await sequelize.close();
    await sendDrop(name, { force: true });
  };
  if (sequelize.getDatabaseName() !== name) {
    await stop();
    throw new Error(
      `The models are connected to "${sequelize.getDatabaseName()}", not the chain database: a static import loads them too early`,
    );
  }
  await auditClient.connect();
  const audit = queryOn(auditClient);
  await prepareSession(audit);
  return { name, sequelize, audit, stop };
};

// Runs `apply` (one migration's up) between two snapshots and judges it against `step`.
export const judgeUp = async (
  audit: Query,
  step: Declarations,
  apply: () => Promise<void>,
): Promise<Verdict> => {
  const before = await captureStructure(audit);
  await captureRows(audit, before, 'rehearsal_rows_before');
  await apply();
  const after = await captureStructure(audit);
  await captureRows(audit, after, 'rehearsal_rows_after');
  const rows = await compareRows(
    audit,
    ['rehearsal_rows_before', before],
    ['rehearsal_rows_after', after],
  );
  await dropRows(audit, 'rehearsal_rows_before');
  await dropRows(audit, 'rehearsal_rows_after');
  return judge(before, after, rows, step);
};
