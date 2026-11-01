import { join } from 'node:path';
import type { Declarations } from '../database/rehearsal-verdict';
import type { Db } from './db';

/*
 * What one migration adds to the chain test (chain.migration.ts) and the rehearsal
 * (database/rehearse.ts). Every migration has a module steps/<migration name>.ts whose default
 * export is a Step; a migration with nothing to seed or assert exports an empty one.
 *
 * The chain test runs each hook in its own test, named after the migration:
 *  - seed: rows written just before this migration's up, against the schema of the migration before
 *    it. They stay for the rest of the run, so every later migration, and every down, runs over them.
 *  - afterUp: assertions right after the up, on the schema this migration made.
 *  - atLatest: assertions once every migration is up, for code that reads through the models (which
 *    describe the latest schema only).
 *  - beforeDown: what a down needs first (a down that refuses some data is shown refusing it here,
 *    then the data is changed so it can run), and anything to compare after it.
 *  - afterDown: assertions right after the down.
 * The forward pass runs seed, up, afterUp for each migration in order, then atLatest; the reverse
 * pass beforeDown, down, afterDown from the latest to the first; then the forward pass again from
 * an empty database, seeds included.
 *
 * rowLoss and declares are the migration's declarations (database/rehearsal-verdict.ts says what
 * each covers): what it changes on purpose in data that exists before it runs, each with the
 * reason. The rehearsal (bun run migrate:rehearse) applies the pending migrations to its copy one
 * at a time and judges each against its own step's declarations, and the chain test judges every
 * migration's up the same way over the rows the steps seeded, so a declaration the migration does
 * not need, or a change it makes and does not declare, shows there first.
 *  - rowLoss: table -> the exact number of rows the up removes, and why. Any other count fails.
 *  - declares: by name, every table (gone, made unlogged or logged, row level security switched,
 *    or rows that cannot be matched on a key to compare), column (dropped, retyped, nullability or
 *    default changed, or values rewritten), constraint (redefined, or its enforcing triggers
 *    switched), index, trigger (redefined, disabled or re-enabled), function and sequence (gone,
 *    moved back, or left behind its column) the up removes or changes. Anything added needs no
 *    declaration.
 * A migration with neither may not lose a row, change a value or a default, or remove, redefine
 * or switch off anything.
 */
export interface Step extends Declarations {
  seed?: (db: Db) => Promise<void>;
  afterUp?: (db: Db) => Promise<void>;
  atLatest?: (db: Db) => Promise<void>;
  beforeDown?: (db: Db) => Promise<void>;
  afterDown?: (db: Db) => Promise<void>;
}

// The step of a migration that seeds and asserts nothing.
export const NO_STEP: Step = {};

export const STEPS_DIR = join(import.meta.dir, 'steps');

// The step module of `migration`; a migration with no module is an error that names the file to add.
export const loadStep = async (migration: string): Promise<Step> => {
  const path = join(STEPS_DIR, `${migration}.ts`);
  if (!(await Bun.file(path).exists())) {
    throw new Error(
      `Migration ${migration} has no step: add server/migration-tests/steps/${migration}.ts (export default NO_STEP when it has nothing to seed or assert)`,
    );
  }
  const module = (await import(path)) as { default?: Step };
  if (module.default === undefined) throw new Error(`${path} has no default export`);
  return module.default;
};
