import { expect } from 'bun:test';
import type { Step } from '../step';

/*
 * Migration 135 (environment values of hub settings stored before the environment layer goes).
 * High tier (migration; it writes settings that change live behaviour). The step sets five variables
 * for the up, over the settings row from before it:
 *  - HUB_MAX_RUNNING_SESSIONS=4, HUB_TASK_DEPENDENCY_GATE=inReview and
 *    HUB_REFUSE_WORKERS_PAST_CONTEXT=TRUE over null columns: adopted;
 *  - HUB_STALL_SECONDS=120 over a stored 100: the stored value stays;
 *  - HUB_RUN_NUDGE_SECONDS=2 (the minimum is 5): skipped, the column stays null.
 * The up writes values into columns that were null, which the declarations name; the rehearsal
 * reports a declaration with nothing to match, so they cost nothing where no variable is set.
 */

const VARIABLES = {
  HUB_MAX_RUNNING_SESSIONS: '4',
  HUB_TASK_DEPENDENCY_GATE: 'inReview',
  HUB_REFUSE_WORKERS_PAST_CONTEXT: 'TRUE',
  HUB_STALL_SECONDS: '120',
  HUB_RUN_NUDGE_SECONDS: '2',
};

const reason = 'the environment value of its variable is stored here when the column was null';

const step: Step = {
  declares: {
    columns: Object.fromEntries(
      [
        'maxRunningSessions',
        'waitTimeoutSeconds',
        'runNudgeSeconds',
        'contextNudgeTokens',
        'stallSeconds',
        'cacheMissTokens',
        'worktreeIdleDays',
        'noteBudgetTokens',
        'maxTurns',
        'taskDependencyGate',
        'refuseContextLimitWorkers',
      ].map((column) => [`hubSettings.${column}`, reason]),
    ),
  },

  seed: async (db) => {
    await db.rows(`UPDATE "hubSettings" SET "stallSeconds" = 100`);
    for (const [variable, value] of Object.entries(VARIABLES)) Bun.env[variable] = value;
  },

  // Bug caught: an env value not stored (the live hub would change behaviour once the environment
  // layer goes), a stored value overwritten, an out-of-bounds value stored, or the up not recording
  // what it adopted (the down could not undo it).
  afterUp: async (db) => {
    for (const variable of Object.keys(VARIABLES)) Reflect.deleteProperty(Bun.env, variable);
    expect(
      await db.rows(
        `SELECT "maxRunningSessions", "taskDependencyGate", "refuseContextLimitWorkers",
                "stallSeconds", "runNudgeSeconds", "maxTurns" FROM "hubSettings"`,
      ),
    ).toEqual([
      {
        maxRunningSessions: 4,
        taskDependencyGate: 'inReview',
        refuseContextLimitWorkers: true,
        stallSeconds: 100,
        runNudgeSeconds: null,
        maxTurns: null,
      },
    ]);
    expect(
      await db.rows(`SELECT "setting" FROM "hubSettingsEnvAdopted" ORDER BY "setting"`),
    ).toEqual([
      { setting: 'maxRunningSessions' },
      { setting: 'refuseContextLimitWorkers' },
      { setting: 'taskDependencyGate' },
    ]);
  },

  // Bug caught: a down that nulls a setting the owner stored (stallSeconds), leaves an adopted one
  // behind, or leaves the record table.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT "maxRunningSessions", "taskDependencyGate", "refuseContextLimitWorkers",
                "stallSeconds" FROM "hubSettings"`,
      ),
    ).toEqual([
      {
        maxRunningSessions: null,
        taskDependencyGate: null,
        refuseContextLimitWorkers: null,
        stallSeconds: 100,
      },
    ]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name = 'hubSettingsEnvAdopted'`,
      ),
    ).toBe(0);
  },
};

export default step;
