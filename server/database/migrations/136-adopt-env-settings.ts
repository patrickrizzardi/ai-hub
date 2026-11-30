import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Hub settings stop reading the environment, so a value set there must be stored first or the hub
 * would change behaviour. For each setting variable below that is set in the process environment
 * the migration runs in (the server service's: `bun run migrate` runs in that service, and so
 * does the rehearsal), whose hubSettings column is still null, and whose value passes the bounds
 * or options the resolver applied, the up stores the value in the column. A stored value is never
 * touched; an empty variable is ignored; a value out of bounds is skipped, as the resolver ignored
 * it. Only variable names are logged, never values.
 *
 * Deploy order matters: compose.yml stops passing these variables to the server service, so run
 * this migration (in the running server container, `bun run migrate:rehearse` then `bun run
 * migrate`) before the container is recreated from the new compose.yml; after that the variables
 * are gone from its environment and nothing is adopted.
 *
 * The bounds are copied here, as they stood when the environment layer went, so this migration
 * does not move when shared/validation/HubSettings.ts does.
 *
 * Adopted columns are recorded in hubSettingsEnvAdopted (setting, value) so the down can null
 * exactly those, and only while the column still holds the adopted value (an owner's later edit
 * stays). The down then drops that table. Nothing is lost by the up: it writes only into nulls.
 */

type Adoption =
  | { variable: string; column: string; kind: 'number'; min: number; max: number; zero: boolean }
  | { variable: string; column: string; kind: 'gate' }
  | { variable: string; column: string; kind: 'toggle' };

const DAY_SECONDS = 86_400;
const GATES: ReadonlyArray<string> = ['done', 'inReview', 'needsReview'];

const number = (
  variable: string,
  column: string,
  bounds: { min: number; max: number; zero: boolean },
): Adoption => ({ variable, column, kind: 'number', ...bounds });

const ADOPTIONS: ReadonlyArray<Adoption> = [
  number('HUB_MAX_RUNNING_SESSIONS', 'maxRunningSessions', { min: 1, max: 100, zero: false }),
  number('HUB_TOOL_TIMEOUT_SECONDS', 'waitTimeoutSeconds', {
    min: 5,
    max: DAY_SECONDS,
    zero: false,
  }),
  number('HUB_RUN_NUDGE_SECONDS', 'runNudgeSeconds', { min: 5, max: DAY_SECONDS, zero: true }),
  number('HUB_CONTEXT_NUDGE_TOKENS', 'contextNudgeTokens', {
    min: 1000,
    max: 1_000_000,
    zero: true,
  }),
  number('HUB_STALL_SECONDS', 'stallSeconds', { min: 5, max: DAY_SECONDS, zero: true }),
  number('HUB_CACHE_MISS_TOKENS', 'cacheMissTokens', { min: 1, max: 1_000_000, zero: true }),
  number('HUB_WORKTREE_IDLE_DAYS', 'worktreeIdleDays', { min: 1, max: 365, zero: true }),
  number('HUB_NOTE_BUDGET_TOKENS', 'noteBudgetTokens', { min: 1, max: 200_000, zero: true }),
  number('HUB_MAX_TURNS', 'maxTurns', { min: 1, max: 200, zero: false }),
  { variable: 'HUB_TASK_DEPENDENCY_GATE', column: 'taskDependencyGate', kind: 'gate' },
  {
    variable: 'HUB_REFUSE_WORKERS_PAST_CONTEXT',
    column: 'refuseContextLimitWorkers',
    kind: 'toggle',
  },
];

// The value to store, or null when the variable's text is not allowed for the setting.
const allowedValue = (adoption: Adoption, raw: string): number | string | boolean | null => {
  if (adoption.kind === 'gate') return GATES.includes(raw) ? raw : null;
  if (adoption.kind === 'toggle') {
    const lowered = raw.toLowerCase();
    if (lowered === 'true') return true;
    if (lowered === 'false') return false;
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) return null;
  if (value === 0 && adoption.zero) return value;
  return value >= adoption.min && value <= adoption.max ? value : null;
};

export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "hubSettingsEnvAdopted" ("setting" TEXT PRIMARY KEY, "value" TEXT NOT NULL)`,
    { transaction },
  );
  const adopted: Array<string> = [];
  const skipped: Array<string> = [];
  for (const adoption of ADOPTIONS) {
    const raw = Bun.env[adoption.variable]?.trim() ?? '';
    if (raw === '') continue;
    const value = allowedValue(adoption, raw);
    if (value === null) {
      skipped.push(adoption.variable);
      continue;
    }
    // The column name comes from the list above, never from the environment.
    const [, stored] = await sequelize.query(
      `WITH stored AS (
         UPDATE "hubSettings" SET "${adoption.column}" = $1 WHERE "id" = 1 AND "${adoption.column}" IS NULL
         RETURNING 1
       )
       INSERT INTO "hubSettingsEnvAdopted" ("setting", "value")
       SELECT $2::text, $3::text FROM stored`,
      { bind: [value, adoption.column, String(value)], transaction },
    );
    if ((stored as { rowCount?: number }).rowCount === 1) adopted.push(adoption.variable);
  }
  console.log(`Stored the environment's value of: ${adopted.join(', ') || 'no setting variable'}`);
  if (skipped.length > 0) {
    console.warn(`Skipped, out of bounds or not an option: ${skipped.join(', ')}`);
  }
};

export const down = async (transaction: Transaction): Promise<void> => {
  const [adopted] = await sequelize.query(
    `SELECT "setting", "value" FROM "hubSettingsEnvAdopted"`,
    { transaction },
  );
  for (const { setting, value } of adopted as Array<{ setting: string; value: string }>) {
    const adoption = ADOPTIONS.find((candidate) => candidate.column === setting);
    if (adoption === undefined) throw new Error(`Unknown adopted setting ${setting}`);
    await sequelize.query(
      `UPDATE "hubSettings" SET "${adoption.column}" = NULL WHERE "id" = 1 AND "${adoption.column}"::text = $1`,
      { bind: [value], transaction },
    );
  }
  await sequelize.query(`DROP TABLE "hubSettingsEnvAdopted"`, { transaction });
};
