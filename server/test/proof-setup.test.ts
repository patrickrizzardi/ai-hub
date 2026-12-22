import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import { insertOpenDrive } from '../modules/browserDriver/driveLog';
import { proofSetupCallbacks } from '../modules/proofSetup/hooks';
import { claimSetupForDrive, discardUnclaimedSetup } from '../modules/proofSetup/store';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;
const world = { user: 0, session: '' };

const clock = (...millisecondsSinceStart: Array<number>): (() => Date) => {
  const times = [...millisecondsSinceStart];
  return () => new Date(Date.UTC(2026, 11, 21) + (times.shift() ?? 0));
};

const bashInput = (event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', command: string) =>
  ({
    hook_event_name: event,
    tool_name: 'Bash',
    tool_input: { command },
    session_id: 'cli',
    transcript_path: '',
    cwd: '/',
  }) as never;

const callMarked = async (
  hooks: ReturnType<typeof proofSetupCallbacks>,
  toolUseId: string,
  command: string,
  failed = false,
): Promise<void> => {
  const signal = new AbortController().signal;
  await hooks.before(bashInput('PreToolUse', command), toolUseId, { signal });
  await hooks.after(bashInput(failed ? 'PostToolUseFailure' : 'PostToolUse', command), toolUseId, {
    signal,
  });
};

beforeAll(async () => {
  h = await startHarness();
  world.user = await h.newUser();
  const account = await h.newAccount(world.user);
  const { default: Session } = await import('../database/models/Session');
  world.session = crypto.randomUUID();
  await Session.create({
    id: world.session,
    accountId: account,
    userId: world.user,
    agentId: null,
    projectId: null,
  });
});

afterAll(async () => {
  await h.stop();
});

interface SetupPhaseRow {
  phase: string;
  calls: number;
  durationMs: number | null;
}

const readDriveSetup = async (driveId: string): Promise<Array<SetupPhaseRow>> =>
  sequelize.query<SetupPhaseRow>(
    `SELECT "phase", count("durationMs")::int AS "calls", sum("durationMs")::int AS "durationMs"
       FROM "proofSetupPhases" WHERE "driveId" = $1 GROUP BY "phase" ORDER BY "phase"`,
    { bind: [driveId], type: QueryTypes.SELECT },
  );

const newDrive = async (): Promise<string> =>
  insertOpenDrive({
    userId: world.user,
    sessionId: world.session,
    projectId: null,
    prNumber: null,
    prHeadSha: null,
    kind: 'manual',
  });

describe('proof setup timing', () => {
  // Medium tier. Bug caught: a drive's setup read back wrong: coding time counted (only marked
  // calls count), a failed call dropped, a phase with no call missing instead of recorded as not
  // measured, or the next drive inheriting the earlier drive's setup (it must read all not measured).
  test('marked calls become the next drive phases and the rest read not measured', async () => {
    const hooks = proofSetupCallbacks(world.session, clock(0, 250, 1000, 1400, 2000, 2100));
    await callMarked(hooks, 'use-migrate-1', 'HUB_PROOF_PHASE=database_migrate bun run migrate');
    await callMarked(
      hooks,
      'use-migrate-2',
      'HUB_PROOF_PHASE=database_migrate bun run migrate',
      true,
    );
    await callMarked(hooks, 'use-coding', 'bun run test some.test.ts');
    const drive = await newDrive();
    await claimSetupForDrive(world.session, drive);
    const phases = await readDriveSetup(drive);
    expect(phases).toEqual([
      { phase: 'database_create', calls: 0, durationMs: null },
      { phase: 'database_migrate', calls: 2, durationMs: 650 },
      { phase: 'seed', calls: 0, durationMs: null },
      { phase: 'server_start', calls: 0, durationMs: null },
      { phase: 'services_start', calls: 0, durationMs: null },
    ]);
    const failed = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "proofSetupPhases" WHERE "driveId" = $1 AND "isError"`,
      { bind: [drive], type: QueryTypes.SELECT },
    );
    expect(failed[0]?.n).toBe(1);

    const second = await newDrive();
    await claimSetupForDrive(world.session, second);
    expect((await readDriveSetup(second)).every(({ durationMs }) => durationMs === null)).toBe(
      true,
    );
  });

  test('an api drive discards the setup rows so a later browser drive does not inherit them', async () => {
    const hooks = proofSetupCallbacks(world.session, clock(0, 100));
    await callMarked(hooks, 'use-seed', 'HUB_PROOF_PHASE=seed curl -s localhost:3000/seed');
    await discardUnclaimedSetup(world.session);
    const drive = await newDrive();
    await claimSetupForDrive(world.session, drive);
    const seed = (await readDriveSetup(drive)).find(({ phase }) => phase === 'seed');
    expect(seed?.durationMs).toBeNull();
  });

  test('an unknown phase name is denied with the valid names', async () => {
    const hooks = proofSetupCallbacks(world.session);
    const output = await hooks.before(
      bashInput('PreToolUse', 'HUB_PROOF_PHASE=migrate bun run migrate'),
      'use-bad',
      { signal: new AbortController().signal },
    );
    expect(JSON.stringify(output)).toContain('"permissionDecision":"deny"');
    expect(JSON.stringify(output)).toContain('database_migrate');
  });
});
