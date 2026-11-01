import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { listMigrations } from '../database/migration-list';
import { CHAIN_PREFIX } from '../database/rehearsal-guards';
import { makeDb } from './db';
import type { Db } from './db';
import { judgeUp, startChainDatabase } from './scratch';
import type { ChainDatabase } from './scratch';
import { dumpSchema } from './schema';
import type { SchemaDump } from './schema';
import { STEPS_DIR, loadStep } from './step';
import type { Step } from './step';

/*
 * The migration chain, on one scratch database, the way a real database meets it: every migration
 * in order over the rows the steps before it seeded, every down from the latest back to the first,
 * then every migration again from empty. High tier (migrations, data integrity): each step's
 * assertions name the bug they catch (steps/<migration>.ts; step.ts says what each hook is for).
 *
 * What the whole run proves on top of the steps: the chain applies from empty; every up changes
 * nothing in the rows and schema before it that its step does not declare (judged as the rehearsal
 * judges a pending migration, scratch.ts judgeUp, so the declarations the rehearsal trusts are
 * checked here against every migration); every down runs over the data the forward pass left;
 * nothing is left once the first migration is down; and the schema the second forward pass builds
 * is the one the first built, so up, down, up holds for the chain.
 *
 * Each migration applies as the runner applies it (database/migrate.ts): its up or down in a
 * transaction of its own. Nothing is recorded in sequelizeMeta, so a step sees the tables the
 * migrations made and nothing else.
 *
 * Not part of `bun run test` (the name keeps it out of bun's test discovery): run it with
 * `bun run test:migrations` in the compose server service, in the last phase of a plan that adds or
 * changes a migration. Every test is one migration's work, well under the suite's 1 s limit. The
 * scratch database is hub_chain_<time>_<random>, dropped when the run ends (scratch.ts says how).
 */

const names = await listMigrations();
const steps = new Map<string, Step>(
  await Promise.all(names.map(async (name) => [name, await loadStep(name)] as const)),
);
const stepOf = (name: string): Step => steps.get(name) ?? {};

// Set by beforeAll; the schema by the test after the first forward pass.
const run: { scratch: ChainDatabase | null; db: Db | null; firstSchema: SchemaDump | null } = {
  scratch: null,
  db: null,
  firstSchema: null,
};
const auditOf = (): ChainDatabase['audit'] => {
  if (run.scratch === null) throw new Error('The scratch database was not started');
  return run.scratch.audit;
};
const dbOf = (): Db => {
  if (run.db === null) throw new Error('The scratch database was not started');
  return run.db;
};

beforeAll(async () => {
  run.scratch = await startChainDatabase();
  const { loadMigration } = await import('../database/migration-utils');
  const db = makeDb(run.scratch.sequelize, loadMigration);
  run.db = db;
  // Every statement below goes through this one pool, which cannot change database.
  const connected = await db.one('SELECT current_database() AS "name"');
  if (connected['name'] !== run.scratch.name || !run.scratch.name.startsWith(CHAIN_PREFIX)) {
    throw new Error(
      `The chain test is connected to "${String(connected['name'])}", not a scratch database`,
    );
  }
});

afterAll(async () => {
  await run.scratch?.stop();
});

const forwardPass = (title: string): void => {
  describe(title, () => {
    for (const name of names) {
      const step = stepOf(name);
      test(`${name}: seed, up, after up`, async () => {
        const db = dbOf();
        await step.seed?.(db);
        // Bug caught: a migration that drops, retypes or rewrites something that existed before it,
        // or loses a row, with no declaration in its step, so the rehearsal would fail it on the
        // real database (or a declaration that names the wrong count or object).
        const verdict = await judgeUp(auditOf(), step, async () => db.migrate(name, 'up'));
        expect(verdict.failures).toEqual([]);
        await step.afterUp?.(db);
      });
    }
    for (const name of names) {
      const { atLatest } = stepOf(name);
      if (atLatest === undefined) continue;
      test(`${name}: at the latest migration`, async () => {
        await atLatest(dbOf());
      });
    }
  });
};

test('every step module names a migration', async () => {
  const stepNames = (await readdir(STEPS_DIR)).map((file) => file.replace(/\.ts$/, ''));
  expect(stepNames.filter((name) => !names.includes(name))).toEqual([]);
});

forwardPass('forward from empty');

test('the schema after the forward pass', async () => {
  run.firstSchema = await dumpSchema(dbOf());
  expect(run.firstSchema['tables']?.length).toBeGreaterThan(0);
});

describe('reverse, from the latest down to the first', () => {
  for (const name of names.toReversed()) {
    const step = stepOf(name);
    test(`${name}: before down, down, after down`, async () => {
      const db = dbOf();
      await step.beforeDown?.(db);
      await db.migrate(name, 'down');
      await step.afterDown?.(db);
    });
  }

  // Bug caught: a down that leaves a table, type, function or index behind, which the next up
  // either trips over or silently keeps.
  test('nothing is left once every migration is down', async () => {
    const left = Object.entries(await dumpSchema(dbOf())).filter(([, rows]) => rows.length > 0);
    expect(left).toEqual([]);
  });
});

forwardPass('forward again, from empty');

// Bug caught: a migration whose up after its down builds something other than its first up did (a
// down that misses an object the up then skips with IF NOT EXISTS, a constraint re-added unvalidated).
test('up, down, up builds the schema the first forward pass built', async () => {
  expect(run.firstSchema).not.toBeNull();
  expect(await dumpSchema(dbOf())).toEqual(run.firstSchema ?? {});
});
