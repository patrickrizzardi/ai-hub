import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { z } from 'zod';
import { ScheduleSchema } from '../../shared/validation/Scheduler';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';
import {
  callerOf,
  holdRuns,
  runOptionsOf,
  SCHEDULER_TOOLS,
  started,
  stubRunner,
} from './schedulerToolsWorld';
import type { Call } from './schedulerToolsWorld';

/*
 * The scheduled-job tools as an agent calls them (claude/tools/scheduler.ts over
 * sessions/hubScheduler.ts and modules/scheduler): the real app, database, dispatch and sweep, the
 * agent runner stubbed, each tool called through the handler a run was given. Medium tier: one
 * integration test per contract, read back through the owner's routes. Who may write which job is
 * scheduler-tool-reach.test.ts.
 */

// oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
type Json = any;

let h: Harness;
let user = 0;
let project = 0;
let otherProject = 0;
let boss: Call;
let bossSeat = 0;
let scoutId = 0;
let outsiderId = 0;
let bossId = 0;
let bossOptions: Awaited<ReturnType<typeof runOptionsOf>>;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  user = await h.newUser();
  await h.newAccount(user);
  project = await h.newProject(user, 'Shop');
  otherProject = await h.newProject(user, 'Elsewhere');
  const agent = async (name: string, tools: Array<string>): Promise<number> =>
    h.newAgent(user, { name, tools, projectIds: [project, otherProject] });
  [bossId, scoutId, outsiderId] = await Promise.all([
    agent('Boss', ['Read', ...SCHEDULER_TOOLS]),
    agent('Scout', ['Read']),
    agent('Outsider', ['Read']),
  ]);
  bossSeat = await h.newSeat(user, bossId);
  await h.newLine(user, bossSeat, await h.newSeat(user, scoutId));
  await h.newSeat(user, outsiderId);
  bossOptions = await runOptionsOf(h, user, bossId, project);
  boss = await callerOf(h, user, bossId, project);
});

afterAll(async () => {
  await h.stop();
});

const SCHEDULE = { kind: 'daily', time: '09:00' };

const createInput = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: `Job ${crypto.randomUUID().slice(0, 8)}`,
  agentId: scoutId,
  projectId: project,
  brief: `Look around ${crypto.randomUUID()}.`,
  schedule: SCHEDULE,
  timeZone: 'Europe/London',
  ...fields,
});

const idOf = (text: string): number => {
  const found = /#(\d+) "/.exec(text)?.[1];
  if (found === undefined) throw new Error(`no job in:\n${text}`);
  return Number(found);
};

// A job made through the tool, and its id.
const made = async (fields: Record<string, unknown> = {}): Promise<number> => {
  const text = await boss('create_scheduled_job', createInput(fields));
  expect(text.startsWith('Created.')).toBe(true);
  return idOf(text);
};

// A job the owner made for an agent the caller does not reach.
const outsiderJob = async (): Promise<Json> => {
  const created = await h.api(user, 'POST', '/api/v1/scheduled-jobs', {
    ...createInput({ agentId: outsiderId }),
  });
  expect(created.status).toBe(201);
  return created.json;
};

const stored = async (jobId: number): Promise<Json> => {
  const read = await h.api(user, 'GET', `/api/v1/scheduled-jobs/${jobId}`);
  expect(read.status).toBe(200);
  return read.json;
};

const runsOf = async (jobId: number): Promise<Array<Json>> =>
  (await h.api(user, 'GET', `/api/v1/scheduled-runs?jobId=${jobId}`)).json;

const sweep = async (now: Date): Promise<void> => {
  const { runScheduleSweep } = await import('../modules/scheduler/sweep');
  await runScheduleSweep(now);
};

const minutes = (count: number): number => count * 60_000;

const openedSocket = async (): Promise<SocketClient> => {
  const socket = h.connect(user);
  await socket.opened;
  return socket;
};

describe('create_scheduled_job', () => {
  // Bug: a job saved but never pushed, so an open Scheduler page misses it until reload; or any
  // field not reaching the stored row.
  test('saves the job as given and shows it live in the owner’s Scheduler', async () => {
    const socket = await openedSocket();
    const input = createInput();
    const text = await boss('create_scheduled_job', input);
    const id = idOf(text);
    expect(await stored(id)).toMatchObject({
      name: input['name'],
      agentId: scoutId,
      projectId: project,
      brief: input['brief'],
      schedule: SCHEDULE,
      timeZone: 'Europe/London',
      enabled: true,
    });
    expect((await stored(id)).nextRunAt).not.toBeNull();
    const pushed = await socket.next((m) => m.kind === 'scheduledJob' && m.row.id === id);
    expect(pushed.row.name).toBe(input['name']);
    await socket.close();
  });

  test('a job created off has no next run, and a bad schedule is refused naming the field', async () => {
    const off = await made({ enabled: false });
    expect((await stored(off)).nextRunAt).toBeNull();
    const name = `Never ${crypto.randomUUID().slice(0, 8)}`;
    const refused = await boss('create_scheduled_job', {
      ...createInput({ name }),
      schedule: { kind: 'cron', expression: 'not a cron' },
    });
    expect(refused.startsWith('Create refused')).toBe(true);
    expect(refused).toContain('schedule');
    const all = (await h.api(user, 'GET', '/api/v1/scheduled-jobs')).json as Array<Json>;
    expect(all.some((job) => job.name === name)).toBe(false);
  });
});

describe('update_scheduled_job', () => {
  // Bug: a field dropped on the way to the store, a change of name moving the next run, or a
  // change reaching the store but not the owner's page.
  test('changes the name, brief, agent and project, and leaves the next run alone', async () => {
    const id = await made({ agentId: bossId });
    const before = (await stored(id)).nextRunAt;
    const socket = await openedSocket();
    const text = await boss('update_scheduled_job', {
      jobId: id,
      name: 'Renamed',
      brief: 'A new brief.',
      agentId: scoutId,
      projectId: otherProject,
    });
    expect(text.startsWith('Saved.')).toBe(true);
    expect(await stored(id)).toMatchObject({
      name: 'Renamed',
      brief: 'A new brief.',
      agentId: scoutId,
      projectId: otherProject,
      nextRunAt: before,
    });
    await socket.next(
      (m) => m.kind === 'scheduledJob' && m.row.id === id && m.row.name === 'Renamed',
    );
    const noProject = await boss('update_scheduled_job', { jobId: id, projectId: null });
    expect(noProject.startsWith('Saved.')).toBe(true);
    expect((await stored(id)).projectId).toBeNull();
    await socket.close();
  });

  // Bug: a new schedule or time zone saved but the next run left on the old time.
  test('a new schedule and time zone move the next run', async () => {
    const id = await made();
    const at = new Date(Date.now() + minutes(60 * 72)).toISOString();
    const text = await boss('update_scheduled_job', {
      jobId: id,
      schedule: { kind: 'once', at },
      timeZone: 'America/New_York',
    });
    expect(text.startsWith('Saved.')).toBe(true);
    expect(await stored(id)).toMatchObject({
      schedule: { kind: 'once', at },
      timeZone: 'America/New_York',
      nextRunAt: at,
    });
  });

  // Bug: a disabled job keeping a next run (it would still fire), or a re-enabled one with none.
  test('enabled false clears the next run and true works it out again', async () => {
    const id = await made();
    await boss('update_scheduled_job', { jobId: id, enabled: false });
    expect(await stored(id)).toMatchObject({ enabled: false, nextRunAt: null });
    await boss('update_scheduled_job', { jobId: id, enabled: true });
    const on = await stored(id);
    expect(on.enabled).toBe(true);
    expect(on.nextRunAt).not.toBeNull();
  });

  // Bug: a once job that has fired staying off after a new time, as through the owner's route.
  test('a new time on a once job that has fired turns it back on', async () => {
    const id = await made({
      schedule: { kind: 'once', at: new Date(Date.now() + minutes(10)).toISOString() },
    });
    await sweep(new Date(Date.now() + minutes(10) + 5000));
    expect(await stored(id)).toMatchObject({ enabled: false, finished: true });
    const again = new Date(Date.now() + minutes(120)).toISOString();
    await boss('update_scheduled_job', {
      jobId: id,
      schedule: { kind: 'once', at: again },
      timeZone: 'Europe/London',
    });
    expect(await stored(id)).toMatchObject({ enabled: true, finished: false, nextRunAt: again });
  });
});

describe('delete_scheduled_job', () => {
  // Bug: the job still on an open Scheduler page after the tool deleted it, or its runs lost with it.
  test('removes the job, keeps its runs, and tells the owner’s page', async () => {
    const id = await made({ enabled: false });
    const run = await boss('run_scheduled_job_now', { jobId: id });
    expect(run.startsWith('Started.')).toBe(true);
    const socket = await openedSocket();
    const text = await boss('delete_scheduled_job', { jobId: id });
    expect(text.startsWith(`Deleted job #${id}`)).toBe(true);
    expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${id}`)).status).toBe(404);
    expect(
      await socket.next((m) => m.kind === 'scheduledJobRemoved' && m.row.id === id),
    ).toMatchObject({
      row: { id },
    });
    const history = (await h.api(user, 'GET', '/api/v1/scheduled-runs')).json as Array<Json>;
    expect(history.filter((one) => one.jobId === null && one.manual)).not.toHaveLength(0);
    await socket.close();
  });
});

describe('preview_schedule', () => {
  // Bug: the tool working out times by its own rules, not the store's.
  test('answers the times the owner’s preview route does', async () => {
    const body = { schedule: SCHEDULE, timeZone: 'Asia/Tokyo' };
    const route = (await h.api(user, 'POST', '/api/v1/scheduled-jobs/preview', body)).json;
    const text = await boss('preview_schedule', body);
    expect(text).toBe(`Next runs: ${route.nextRunAt.join(', ')}.`);
    expect(route.nextRunAt).toHaveLength(3);
  });
});

describe('run_scheduled_job_now', () => {
  // Bug: Run now not starting a session of the job's agent with its brief, or moving the schedule.
  test('starts the job’s run at once, also when it is off', async () => {
    const brief = `Check the docs ${crypto.randomUUID()}`;
    const id = await made({ brief, enabled: false });
    const before = started.length;
    const text = await boss('run_scheduled_job_now', { jobId: id });
    expect(text.startsWith('Started.')).toBe(true);
    expect(started.slice(before).some((one) => one.prompt.includes(brief))).toBe(true);
    expect(await runsOf(id)).toMatchObject([{ manual: true, status: 'ran' }]);
    expect((await stored(id)).nextRunAt).toBeNull();
  });

  // Bug: a refusal swallowed or thrown past the tool, leaving the agent without the reason.
  test('the reasons it is refused reach the agent as text', async () => {
    const limited = await h.newAgent(user, {
      name: 'Limited',
      tools: ['Read'],
      projectIds: [project],
    });
    await h.newLine(user, bossSeat, await h.newSeat(user, limited, 1));
    const release = holdRuns();
    const first = await made({ agentId: limited, enabled: false });
    const second = await made({ agentId: limited, enabled: false });
    expect((await boss('run_scheduled_job_now', { jobId: first })).startsWith('Started.')).toBe(
      true,
    );
    const full = await boss('run_scheduled_job_now', { jobId: second });
    expect(full.startsWith('Run refused')).toBe(true);
    expect(full).toContain('allows at once');
    release();
    expect(await runsOf(second)).toHaveLength(0);

    const idle = await made({ enabled: false });
    expect((await h.api(user, 'POST', '/api/v1/pause-all/pause')).status).toBe(200);
    try {
      const paused = await boss('run_scheduled_job_now', { jobId: idle });
      expect(paused).toContain('Pause all is on');
      expect(await runsOf(idle)).toHaveLength(0);
    } finally {
      await h.api(user, 'POST', '/api/v1/pause-all/resume');
    }
  });
});

describe('the reads', () => {
  // Bug: the reads cut to the caller's reach, hiding the jobs of agents it does not lead.
  test('list and read cover a job of an agent the caller does not reach', async () => {
    const theirs = await outsiderJob();
    const list = await boss('list_scheduled_jobs', {});
    expect(list).toContain(`#${theirs.id} "${theirs.name}"`);
    const read = await boss('read_scheduled_job', { jobId: theirs.id });
    expect(read).toContain(theirs.brief);
    expect(read).toContain('Outsider');
    expect((await boss('read_scheduled_job', { jobId: 999_999 })).startsWith('Read refused')).toBe(
      true,
    );
  });

  // Bug: the filters not reaching the store, or the report and assumptions missing from a run read.
  test('the history is filtered and a run is read whole', async () => {
    const id = await made({ enabled: false });
    const { default: ScheduledRun } = await import('../database/models/ScheduledRun');
    const settledRun = async (outcome: string, reply: string): Promise<number> =>
      (
        await ScheduledRun.create({
          jobId: id,
          userId: user,
          jobName: 'Seeded',
          agentName: 'Scout',
          dueAt: new Date('2026-01-01T09:00:00Z'),
          status: 'ran',
          startedAt: new Date('2026-01-01T09:00:00Z'),
          settledAt: new Date('2026-01-01T09:05:00Z'),
          outcome: outcome as 'madeChanges',
          assumptions: ['main is the default'],
          reply,
        })
      ).id;
    const changes = await settledRun('madeChanges', 'Deleted two branches.');
    const findings = await settledRun('reportedFindings', 'Two stale branches.');
    const all = await boss('read_scheduled_runs', { jobId: id });
    expect(all).toContain(`run #${changes}`);
    expect(all).toContain(`run #${findings}`);
    const filtered = await boss('read_scheduled_runs', { jobId: id, outcome: 'madeChanges' });
    expect(filtered).toContain(`run #${changes}`);
    expect(filtered).not.toContain(`run #${findings}`);
    expect(await boss('read_scheduled_runs', { jobId: id, status: 'skipped' })).toBe(
      'No scheduled runs match.',
    );
    const whole = await boss('read_scheduled_run', { runId: changes });
    expect(whole).toContain('Report:\nDeleted two branches.');
    expect(whole).toContain('- main is the default');
    expect((await boss('read_scheduled_run', { runId: 999_999 })).startsWith('Read refused')).toBe(
      true,
    );
  });
});

describe('the schedule kinds', () => {
  const EXAMPLES: Record<string, unknown> = {
    once: { kind: 'once', at: '2099-01-01T09:00:00.000Z' },
    hourly: { kind: 'hourly', minute: 30 },
    everyNHours: { kind: 'everyNHours', hours: 6, startAt: '2099-01-01T09:00:00.000Z' },
    daily: { kind: 'daily', time: '09:00' },
    weekly: { kind: 'weekly', time: '09:00', weekdays: [1, 3] },
    monthly: { kind: 'monthly', time: '09:00', dayOfMonth: 'last' },
    cron: { kind: 'cron', expression: '0 9 * * 1' },
  };

  // Bug: the tool's input schema and the owner's validation drifting apart, so a kind the routes
  // take is refused by the tool before it reaches the store (or the reverse).
  test.each(Object.entries(EXAMPLES))(
    '%s passes the tool’s input and the owner’s validation',
    (_kind, example) => {
      const preview = bossOptions.hubTools?.tools.find((tool) => tool.name === 'preview_schedule');
      if (preview === undefined) throw new Error('the run has no preview_schedule');
      const toolInput = z
        .object(preview.inputSchema)
        .safeParse({ schedule: example, timeZone: 'UTC' });
      expect(toolInput.success).toBe(true);
      expect(v.safeParse(ScheduleSchema, example).success).toBe(true);
    },
  );
});
