import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn, TurnPrompt } from '../modules/claude/execute';
import { textOf } from '../modules/claude/turnInput';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { hubRun, newSession, sql, spend } from './usageWorld';
import type { World } from './usageWorld';

/*
 * Scheduled agent starts (card #451; modules/scheduler, transport/http/scheduler.ts): the real app,
 * database, dispatch and sweep, with the agent runner replaced by a stub (harness.ts) and the
 * sweep's clock passed in. Medium tier: one integration test per contract (the routes, the sweep's
 * start, the settlement). High tier (data integrity, authorization): the due-time rules (missed,
 * skipped, once), the cross-user negatives, and what reaches the Inbox.
 */

interface Started {
  sessionId: string;
  prompt: string;
  options: RunOptions;
}

const started: Array<Started> = [];
// runs of the stub wait for this before they end: a test holds it to keep a session running
let gate: Promise<void> = Promise.resolve();
// what the stub's next run answers with
let reply = 'Looked around.\nOUTCOME: Reported findings\nASSUMPTIONS:\n- main is the default';

const newestText = (prompt: TurnPrompt): string =>
  typeof prompt === 'string' ? prompt : textOf(prompt.at(-1) ?? '');

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  started.push({ sessionId: session.id, prompt: newestText(prompt), options });
  const answer = reply;
  const done = (async () => {
    await gate;
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: answer }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

// oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
type Json = any;

let h: Harness;
let user = 0;
let stranger = 0;
let world: World;
let project = 0;
let agent = 0;
let strangerAgent = 0;

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  [user, stranger] = await Promise.all([h.newUser(), h.newUser()]);
  const [accountId] = await Promise.all([h.newAccount(user), h.newAccount(stranger)]);
  world = { userId: user, accountId };
  project = await h.newProject(user, 'Shop');
  agent = await h.newAgent(user, { name: 'Scout', tools: ['Read'], projectIds: [project] });
  const strangerProject = await h.newProject(stranger, 'Theirs');
  strangerAgent = await h.newAgent(stranger, { name: 'Theirs', projectIds: [strangerProject] });
});

afterAll(async () => {
  await h.stop();
});

const daily = { kind: 'daily', time: '09:00' };

const jobBody = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Stale branches',
  agentId: agent,
  projectId: project,
  brief: 'Look for stale branches and report them.',
  schedule: daily,
  timeZone: 'Europe/London',
  ...fields,
});

const createJob = async (fields: Record<string, unknown> = {}): Promise<Json> => {
  const created = await h.api(user, 'POST', '/api/v1/scheduled-jobs', jobBody(fields));
  expect(created.status).toBe(201);
  return created.json;
};

// Puts the job's next due time where the test wants it.
const dueAt = async (jobId: number, at: Date | null): Promise<void> => {
  await sql(`UPDATE "scheduledJobs" SET "nextRunAt" = $1 WHERE "id" = $2`, [at, jobId]);
};

const runsOf = async (jobId: number): Promise<Array<Json>> =>
  (await h.api(user, 'GET', `/api/v1/scheduled-runs?jobId=${jobId}`)).json;

const sweep = async (now: Date): Promise<void> => {
  const { runScheduleSweep } = await import('../modules/scheduler/sweep');
  await runScheduleSweep(now);
};

const minutes = (count: number): number => count * 60_000;

// Polls for a condition the app reaches in the background (a run's close is written after the run).
const until = async (check: () => Promise<boolean>): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (await check()) return;
    await Bun.sleep(5);
  }
  throw new Error('the condition was not reached');
};

// An agent that allows one running session at a time, and a hold on the stub's runs.
const oneAtATime = async (name: string): Promise<{ agentId: number; release: () => void }> => {
  const agentId = await h.newAgent(user, { name, tools: ['Read'], projectIds: [project] });
  await h.newSeat(user, agentId, 1);
  const held = Promise.withResolvers<void>();
  gate = held.promise;
  return { agentId, release: held.resolve };
};

const closedRuns = async (sessionId: string): Promise<boolean> =>
  (await sql(`SELECT 1 FROM "runs" WHERE "sessionId" = $1 AND "endedAt" IS NOT NULL`, [sessionId]))
    .length > 0;

describe('the routes', () => {
  test('a job is created, read, changed, switched off and on, and deleted', async () => {
    const created = await createJob();
    expect(created).toMatchObject({
      name: 'Stale branches',
      agentName: 'Scout',
      projectName: 'Shop',
      enabled: true,
      finished: false,
      running: false,
      warning: null,
    });
    expect(Date.parse(created.nextRunAt)).toBeGreaterThan(Date.now());
    expect(created.counts.runs).toBe(0);

    const listed = await h.api(user, 'GET', '/api/v1/scheduled-jobs');
    expect(listed.json.map((job: Json) => job.id)).toContain(created.id);

    const renamed = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${created.id}`, {
      name: 'Renamed',
    });
    expect(renamed.json.name).toBe('Renamed');
    expect(renamed.json.nextRunAt).toBe(created.nextRunAt);

    const off = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${created.id}`, {
      enabled: false,
    });
    expect(off.json).toMatchObject({ enabled: false, nextRunAt: null });
    const on = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${created.id}`, {
      enabled: true,
    });
    expect(Date.parse(on.json.nextRunAt)).toBeGreaterThan(Date.now());

    const weekly = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${created.id}`, {
      schedule: { kind: 'weekly', time: '08:30', weekdays: [1] },
      timeZone: 'America/New_York',
    });
    expect(weekly.json.schedule).toEqual({ kind: 'weekly', time: '08:30', weekdays: [1] });

    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${created.id}`)).status).toBe(204);
    expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${created.id}`)).status).toBe(404);
  });

  test('every schedule kind is saved, and a bad one is refused with the field named', async () => {
    const soon = new Date(Date.now() + minutes(90)).toISOString();
    const schedules = [
      { kind: 'once', at: soon },
      { kind: 'hourly', minute: 15 },
      { kind: 'everyNHours', hours: 6, startAt: soon },
      daily,
      { kind: 'weekly', time: '09:00', weekdays: [1, 5] },
      { kind: 'monthly', time: '09:00', dayOfMonth: 'last' },
      { kind: 'cron', expression: '0 9 * * 1-5' },
    ];
    for (const schedule of schedules) {
      const saved = await h.api(user, 'POST', '/api/v1/scheduled-jobs', jobBody({ schedule }));
      expect(saved.status).toBe(201);
      expect(saved.json.schedule).toEqual(schedule);
      expect(saved.json.nextRunAt).not.toBeNull();
    }
    const past = await h.api(
      user,
      'POST',
      '/api/v1/scheduled-jobs',
      jobBody({ schedule: { kind: 'once', at: '2020-01-01T00:00:00Z' } }),
    );
    expect(past.status).toBe(400);
    expect(past.json.issues[0].path).toBe('schedule');
    const badCron = await h.api(
      user,
      'POST',
      '/api/v1/scheduled-jobs',
      jobBody({ schedule: { kind: 'cron', expression: '* * *' } }),
    );
    expect(badCron.status).toBe(400);
    const preview = await h.api(user, 'POST', '/api/v1/scheduled-jobs/preview', {
      schedule: daily,
      timeZone: 'Europe/London',
    });
    expect(preview.json.nextRunAt).toHaveLength(3);
  });

  // Bug (authorization): one user reading, changing, running or deleting another's job or run, or
  // scheduling their own job onto another user's agent.
  test('another user’s job, run and agent are not reachable', async () => {
    const job = await createJob();
    const [run] = [
      await (async (): Promise<Json> => {
        const inserted = await sql(
          `INSERT INTO "scheduledRuns"
             ("jobId", "userId", "jobName", "agentName", "dueAt", "status", "settledAt")
           VALUES ($1, $2, 'Stale branches', 'Scout', now(), 'missed', now()) RETURNING "id"`,
          [job.id, user],
        );
        return inserted[0];
      })(),
    ];
    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/api/v1/scheduled-jobs/${job.id}`],
      ['PATCH', `/api/v1/scheduled-jobs/${job.id}`, { name: 'Mine now' }],
      ['DELETE', `/api/v1/scheduled-jobs/${job.id}`],
      ['POST', `/api/v1/scheduled-jobs/${job.id}/run-now`],
      ['GET', `/api/v1/scheduled-runs/${run?.['id']}`],
      ['POST', `/api/v1/scheduled-runs/${run?.['id']}/read`],
    ];
    for (const [method, path, body] of attempts) {
      expect((await h.api(stranger, method, path, body)).status).toBe(404);
    }
    expect((await h.api(stranger, 'GET', '/api/v1/scheduled-jobs')).json).toEqual([]);
    expect((await h.api(stranger, 'GET', '/api/v1/scheduled-runs')).json).toEqual([]);
    expect((await h.api(stranger, 'GET', '/api/v1/scheduled-runs/stats')).json).toEqual([]);
    const theirAgent = await h.api(
      user,
      'POST',
      '/api/v1/scheduled-jobs',
      jobBody({ agentId: strangerAgent }),
    );
    expect(theirAgent.status).toBe(400);
    expect(theirAgent.json.issues[0].path).toBe('agentId');
    expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(200);
  });
});

describe('deleting a job', () => {
  // Bug (data loss, approved frame 12): the runs of a deleted job wiped with it, or a run left
  // reading wrongly (no name, a broken History, Inbox or By job row) once its job is gone.
  test('its runs stay in History, in the Inbox and in the By job table, with the names it had', async () => {
    const job = await createJob({ name: 'Doomed' });
    const now = new Date();
    await dueAt(job.id, new Date(now.getTime() - minutes(5 * 60)));
    await sweep(now);
    const settled = await sql(
      `INSERT INTO "scheduledRuns" ("jobId", "userId", "jobName", "agentName", "projectName", "dueAt",
         "status", "startedAt", "settledAt", "outcome", "inboxState", "agentCount", "totalTokens")
       VALUES ($1, $2, 'Doomed', 'Scout', 'Shop', now(), 'ran', now(), now(), 'reportedFindings',
         'open', 2, 500) RETURNING "id"`,
      [job.id, user],
    );
    const settledId = Number(settled[0]?.['id']);
    await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${job.id}`, { name: 'Renamed doomed' });

    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(204);
    expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(404);

    const history = (await h.api(user, 'GET', '/api/v1/scheduled-runs')).json.filter(
      (run: Json) => run.jobName === 'Renamed doomed',
    );
    expect(history).toHaveLength(2);
    for (const run of history) expect(run.jobId).toBeNull();
    const detail = (await h.api(user, 'GET', `/api/v1/scheduled-runs/${settledId}`)).json;
    expect(detail).toMatchObject({
      jobId: null,
      jobName: 'Renamed doomed',
      agentName: 'Scout',
      projectName: 'Shop',
      status: 'ran',
      phase: 'settled',
      outcome: 'reportedFindings',
      inboxState: 'open',
    });

    const inbox = (await h.api(user, 'GET', '/api/v1/scheduled-runs/inbox')).json;
    expect(inbox.map((run: Json) => run.id)).toContain(settledId);
    const done = await h.api(user, 'POST', `/api/v1/scheduled-runs/${settledId}/read`);
    expect(done.json.inboxState).toBe('read');

    const stats = (await h.api(user, 'GET', '/api/v1/scheduled-runs/stats')).json;
    const row = stats.find((one: Json) => one.jobName === 'Renamed doomed');
    expect(row).toMatchObject({ jobId: null });
    expect(row.counts).toMatchObject({ runs: 2, reportedFindings: 1, missed: 1 });
  });

  // Bug: a run still waiting for a place when its job is deleted staying waiting for ever (nothing
  // can start it), or starting a session for a job that is gone.
  test('a run that was only waiting for a place goes with the job; a running one stays', async () => {
    const { agentId, release } = await oneAtATime('Deleted while waiting');
    const first = await createJob({ agentId });
    const second = await createJob({ agentId, name: 'Waits' });
    const now = new Date();
    await dueAt(first.id, new Date(now.getTime() - 2000));
    await dueAt(second.id, new Date(now.getTime() - 1000));
    const before = started.length;
    await sweep(now);
    expect(started.length).toBe(before + 1);
    expect((await runsOf(second.id))[0].phase).toBe('waiting');
    const [firstRun] = await runsOf(first.id);

    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${second.id}`)).status).toBe(204);
    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${first.id}`)).status).toBe(204);
    const afterFirst = (await h.api(user, 'GET', `/api/v1/scheduled-runs/${firstRun.id}`)).json;
    expect(afterFirst).toMatchObject({ jobId: null, phase: 'running' });
    const waiting = await sql(
      `SELECT 1 FROM "scheduledRuns" WHERE "userId" = $1 AND "jobName" = 'Waits'`,
      [user],
    );
    expect(waiting).toHaveLength(0);

    release();
    await until(async () => closedRuns(firstRun.sessionId));
    await sweep(now);
    expect(started.length).toBe(before + 1);
  });

  // Bug: a job deleted by one user reaching another user's runs, or deleting twice answering 204.
  test('another user cannot delete it, and a second delete is a 404', async () => {
    const job = await createJob();
    expect((await h.api(stranger, 'DELETE', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(404);
    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(204);
    expect((await h.api(user, 'DELETE', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(404);
  });
});

describe('the sweep', () => {
  // Bug: a due job that does not start its session, starts it twice, or starts it without the
  // brief and the hub's no-questions block.
  test('a due job starts one session of its agent in its project, with the brief and the block', async () => {
    const job = await createJob({ name: 'Start me' });
    const before = started.length;
    const due = new Date();
    await dueAt(job.id, new Date(due.getTime() - 1000));
    await sweep(due);
    await sweep(due);
    expect(started.length).toBe(before + 1);
    const prompt = started.at(-1)?.prompt ?? '';
    expect(prompt.startsWith('Look for stale branches and report them.')).toBe(true);
    expect(prompt).toContain('No one is watching this run');
    expect(prompt).toContain('OUTCOME:');

    const [run] = await runsOf(job.id);
    expect(run).toMatchObject({ status: 'ran', manual: false, jobName: 'Start me' });
    expect(run.sessionId).toBe(started.at(-1)?.sessionId);
    const view = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).json;
    expect(Date.parse(view.nextRunAt)).toBeGreaterThan(due.getTime());
    const session = (await h.api(user, 'GET', `/api/v1/sessions/${run.sessionId}`)).json;
    expect(session).toMatchObject({ agentId: agent, projectId: project });
  });

  // Bug (data integrity): a hub that was down firing a run late, one row per missed slot, or
  // the job not going on from its next slot.
  test('a run due while the hub was down is logged missed once, and the job goes on', async () => {
    const job = await createJob({ schedule: { kind: 'hourly', minute: 0 } });
    const before = started.length;
    const now = new Date();
    await dueAt(job.id, new Date(now.getTime() - minutes(5 * 60)));
    await sweep(now);
    await sweep(now);
    expect(started.length).toBe(before);
    const runs = await runsOf(job.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'missed', phase: null, outcome: null });
    const view = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).json;
    expect(Date.parse(view.nextRunAt)).toBeGreaterThan(now.getTime());
    expect(view.counts.missed).toBe(1);
  });

  // Bug: two runs of one job at once, or an overlap dropped silently instead of logged and flagged.
  test('a run due while the previous one is still going is skipped, and the job is flagged', async () => {
    const job = await createJob();
    const before = started.length;
    const now = new Date();
    await dueAt(job.id, new Date(now.getTime() - 1000));
    await sweep(now);
    expect(started.length).toBe(before + 1);
    await dueAt(job.id, new Date(now.getTime() - 1000));
    await sweep(now);
    expect(started.length).toBe(before + 1);
    const [skipped, first] = await runsOf(job.id);
    expect(skipped).toMatchObject({ status: 'skipped', blockedByRunId: first.id, outcome: null });
    const view = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).json;
    expect(view.running).toBe(true);
    expect(view.warning).toMatchObject({
      runId: skipped.id,
      blockedByRunId: first.id,
      blockedBySessionId: first.sessionId,
    });
    expect(view.counts.skipped).toBe(1);
    // Run now is refused while that run goes
    expect((await h.api(user, 'POST', `/api/v1/scheduled-jobs/${job.id}/run-now`)).status).toBe(
      409,
    );
  });

  // Bug: a once job running twice, or turning itself on again; an off job running at all. Asserted
  // on this job's own runs: the sweeps below run ahead of the clock and also reach the jobs other
  // tests left (an hourly one can fall due inside that gap), so a count of all starts would pass or
  // fail by the time of day the suite runs.
  test('a once job runs once and turns itself off; an off job never runs', async () => {
    const once = await createJob({
      schedule: { kind: 'once', at: new Date(Date.now() + minutes(10)).toISOString() },
    });
    const off = await createJob({ enabled: false });
    const now = new Date(Date.now() + minutes(10) + 5000);
    await sweep(now);
    await sweep(new Date(now.getTime() + minutes(60 * 24)));
    const onceRuns = await runsOf(once.id);
    expect(onceRuns).toHaveLength(1);
    expect(onceRuns[0]).toMatchObject({ status: 'ran', manual: false });
    expect(started.map((one) => one.sessionId)).toContain(onceRuns[0].sessionId);
    expect(await runsOf(off.id)).toHaveLength(0);
    const view = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${once.id}`)).json;
    expect(view).toMatchObject({ enabled: false, nextRunAt: null, finished: true });
  });

  // Bug: the editor tells the owner to "pick a new time to run it again" on a finished once job, and
  // the save left the job off, so it never ran again.
  test('a new time on a once job that has fired turns it back on; Run now alone does not', async () => {
    const once = await createJob({
      schedule: { kind: 'once', at: new Date(Date.now() + minutes(10)).toISOString() },
    });
    await sweep(new Date(Date.now() + minutes(10) + 5000));
    const again = new Date(Date.now() + minutes(120)).toISOString();
    const rearmed = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${once.id}`, {
      schedule: { kind: 'once', at: again },
      timeZone: 'Europe/London',
    });
    expect(rearmed.json).toMatchObject({ enabled: true, finished: false, nextRunAt: again });

    const byHand = await createJob({
      enabled: false,
      schedule: { kind: 'once', at: new Date(Date.now() + minutes(30)).toISOString() },
    });
    expect((await h.api(user, 'POST', `/api/v1/scheduled-jobs/${byHand.id}/run-now`)).status).toBe(
      200,
    );
    const stillOff = await h.api(user, 'PATCH', `/api/v1/scheduled-jobs/${byHand.id}`, {
      schedule: { kind: 'once', at: again },
      timeZone: 'Europe/London',
    });
    expect(stillOff.json).toMatchObject({ enabled: false, nextRunAt: null });
  });

  // Bug: a run starting past the agent limit, or being lost when no place is free instead of waiting.
  test('a run waits while its agent’s seat is full and starts when a place frees', async () => {
    const { agentId, release } = await oneAtATime('Limited');
    const first = await createJob({ agentId });
    const second = await createJob({ agentId });
    const now = new Date();
    // distinct due times: the sweep fires oldest first, and a tie would leave the order to Postgres
    await dueAt(first.id, new Date(now.getTime() - 2000));
    await dueAt(second.id, new Date(now.getTime() - 1000));
    const before = started.length;
    await sweep(now);
    expect(started.length).toBe(before + 1);
    const [firstRun] = await runsOf(first.id);
    expect(firstRun.phase).toBe('running');
    expect((await runsOf(second.id))[0]).toMatchObject({
      status: 'ran',
      phase: 'waiting',
      sessionId: null,
    });
    expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${second.id}`)).json.running).toBe(
      true,
    );

    release();
    await until(async () => closedRuns(firstRun.sessionId));
    await sweep(now);
    expect(started.length).toBe(before + 2);
    expect((await runsOf(second.id))[0].phase).toBe('running');
  });

  test('Run now works on an off job, and is refused with the reason when no place is free', async () => {
    const job = await createJob({ enabled: false });
    const before = started.length;
    const ran = await h.api(user, 'POST', `/api/v1/scheduled-jobs/${job.id}/run-now`);
    expect(ran.status).toBe(200);
    expect(ran.json).toMatchObject({ manual: true, status: 'ran', phase: 'running' });
    expect(started.length).toBe(before + 1);
    expect(
      (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).json.nextRunAt,
    ).toBeNull();

    const { agentId, release } = await oneAtATime('Full');
    const busy = await createJob({ agentId, enabled: false });
    const idle = await createJob({ agentId, enabled: false });
    expect((await h.api(user, 'POST', `/api/v1/scheduled-jobs/${busy.id}/run-now`)).status).toBe(
      200,
    );
    const refused = await h.api(user, 'POST', `/api/v1/scheduled-jobs/${idle.id}/run-now`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain('allows at once');
    expect(await runsOf(idle.id)).toHaveLength(0);
    release();
    await until(async () => closedRuns((await runsOf(busy.id))[0].sessionId));
  });
});

describe('Pause all', () => {
  const pauseAll = async (): Promise<void> => {
    expect((await h.api(user, 'POST', '/api/v1/pause-all/pause')).status).toBe(200);
  };
  const resumeAll = async (): Promise<void> => {
    expect((await h.api(user, 'POST', '/api/v1/pause-all/resume')).status).toBe(200);
  };

  // Bug (Chief's decision): a job firing while Pause all is on, or being dropped silently instead
  // of logged with why; a once job left on with no next run.
  test('a due job is logged skipped with the reason and starts nothing; a once job turns itself off', async () => {
    const daily = await createJob();
    const once = await createJob({
      schedule: { kind: 'once', at: new Date(Date.now() + minutes(10)).toISOString() },
    });
    const now = new Date(Date.now() + minutes(10) + 5000);
    await dueAt(daily.id, new Date(now.getTime() - 1000));
    await pauseAll();
    try {
      const before = started.length;
      await sweep(now);
      expect(started.length).toBe(before);
      const [skipped] = await runsOf(daily.id);
      expect(skipped).toMatchObject({
        status: 'skipped',
        skipReason: 'Pause all was on',
        blockedByRunId: null,
        phase: null,
        sessionId: null,
      });
      const detail = (await h.api(user, 'GET', `/api/v1/scheduled-runs/${skipped.id}`)).json;
      expect(detail).toMatchObject({ skipReason: 'Pause all was on', error: null });
      const view = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${daily.id}`)).json;
      expect(view.warning).toMatchObject({ runId: skipped.id, reason: 'Pause all was on' });
      expect(Date.parse(view.nextRunAt)).toBeGreaterThan(now.getTime());
      expect((await runsOf(once.id))[0]).toMatchObject({ status: 'skipped' });
      expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${once.id}`)).json).toMatchObject({
        enabled: false,
        nextRunAt: null,
        finished: true,
      });
    } finally {
      await resumeAll();
    }
  });

  // Bug: a run waiting for a place when Pause all is pressed being started anyway, or skipped, which
  // would drop work the owner only meant to pause.
  test('a run already waiting is held, and starts on the first sweep after Resume all', async () => {
    const job = await createJob();
    const inserted = await sql(
      `INSERT INTO "scheduledRuns" ("jobId", "userId", "jobName", "agentName", "dueAt", "status")
       VALUES ($1, $2, 'Stale branches', 'Scout', now(), 'ran') RETURNING "id"`,
      [job.id, user],
    );
    const waitingId = Number(inserted[0]?.['id']);
    await pauseAll();
    const now = new Date();
    try {
      const before = started.length;
      await sweep(now);
      expect(started.length).toBe(before);
      expect((await runsOf(job.id))[0]).toMatchObject({
        id: waitingId,
        status: 'ran',
        phase: 'waiting',
        sessionId: null,
      });
    } finally {
      await resumeAll();
    }
    await sweep(now);
    expect((await runsOf(job.id))[0]).toMatchObject({ id: waitingId, status: 'ran' });
    expect((await runsOf(job.id))[0].phase).not.toBe('waiting');
    expect((await runsOf(job.id))[0].sessionId).not.toBeNull();
  });

  test('Run now is refused with the reason while it is on', async () => {
    const job = await createJob({ enabled: false });
    await pauseAll();
    try {
      const refused = await h.api(user, 'POST', `/api/v1/scheduled-jobs/${job.id}/run-now`);
      expect(refused.status).toBe(409);
      expect(refused.json.error).toBe(
        'Pause all is on, so nothing starts. Resume all first, then Run now.',
      );
      expect(await runsOf(job.id)).toHaveLength(0);
    } finally {
      await resumeAll();
    }
    expect((await h.api(user, 'POST', `/api/v1/scheduled-jobs/${job.id}/run-now`)).status).toBe(
      200,
    );
  });
});

describe('settling a run', () => {
  const FINISHED_AT = new Date('2026-01-01T00:10:00Z');
  const LATER = new Date('2026-01-01T01:00:00Z');

  interface Tree {
    jobId: number;
    runId: number;
    rootId: string;
    childId: string;
  }

  // A run of a new job whose root session dispatched one child; the root's last run ended with `reply`.
  const seedRun = async (
    closing: { reply: string; outcome?: 'finished' | 'failed' | 'stopped'; error?: string },
    shape: { childRunOpen?: boolean } = {},
  ): Promise<Tree> => {
    const job = await createJob({ name: `Job ${crypto.randomUUID().slice(0, 6)}` });
    const rootId = await newSession(world, agent);
    const childId = await newSession(world, agent, { parent: rootId });
    await spend(world, rootId, FINISHED_AT, { input: 100, output: 50, cost: 700 });
    await spend(world, childId, FINISHED_AT, {
      input: 10,
      cacheRead: 900,
      cacheWrite: 40,
      cost: 300,
    });
    await sql(
      `UPDATE "sessions" SET "contextTokens" = 4000, "contextWindow" = 200000 WHERE "id" = $1`,
      [rootId],
    );
    await sql(
      `UPDATE "sessions" SET "contextTokens" = 9000, "contextWindow" = 200000 WHERE "id" = $1`,
      [childId],
    );
    await hubRun(world, childId, {
      startedAt: new Date(FINISHED_AT.getTime() - 60_000),
      ...(shape.childRunOpen === true
        ? {}
        : { endedAt: FINISHED_AT, outcome: 'finished' as const }),
    });
    const rootRunId = await hubRun(world, rootId, {
      startedAt: new Date(FINISHED_AT.getTime() - 120_000),
      endedAt: FINISHED_AT,
      outcome: closing.outcome ?? 'finished',
      ...(closing.error === undefined ? {} : { error: closing.error }),
    });
    await sql(`UPDATE "runs" SET "reply" = $1 WHERE "runId" = $2`, [closing.reply, rootRunId]);
    const inserted = await sql(
      `INSERT INTO "scheduledRuns"
         ("jobId", "userId", "jobName", "agentName", "dueAt", "status", "startedAt", "sessionId")
       VALUES ($1, $2, 'Stale branches', 'Scout', $3, 'ran', $3, $4) RETURNING "id"`,
      [job.id, user, new Date(FINISHED_AT.getTime() - 130_000), rootId],
    );
    return { jobId: job.id, runId: Number(inserted[0]?.['id']), rootId, childId };
  };

  const settle = async (now: Date): Promise<void> => {
    const { settleRuns } = await import('../modules/scheduler/settle');
    await settleRuns(now);
  };

  const runView = async (runId: number): Promise<Json> =>
    (await h.api(user, 'GET', `/api/v1/scheduled-runs/${runId}`)).json;

  // Bug: tree totals counting only the root, a peak read from the wrong session, the outcome and
  // assumptions not captured, or a Reported findings run not reaching the Inbox.
  test('a run settles with its tree’s totals, its outcome and its assumptions, and joins the Inbox', async () => {
    const tree = await seedRun({
      reply:
        'Two stale branches.\nOUTCOME: Reported findings\nASSUMPTIONS:\n- stale means 90 days\n- main is default',
    });
    await settle(LATER);
    const run = await runView(tree.runId);
    expect(run).toMatchObject({
      phase: 'settled',
      outcome: 'reportedFindings',
      assumptions: ['stale means 90 days', 'main is default'],
      agentCount: 2,
      totalTokens: 100 + 50 + 10 + 900 + 40,
      costMicros: 1000,
      peakContextTokens: 9000,
      peakContextWindow: 200_000,
      peakContextAgentName: 'Scout',
      inboxState: 'open',
    });
    expect(run.report).toContain('Two stale branches.');
    expect(run.durationMs).toBeGreaterThan(0);

    const inbox = await h.api(user, 'GET', '/api/v1/scheduled-runs/inbox');
    expect(inbox.json.map((item: Json) => item.id)).toContain(tree.runId);
    const read = await h.api(user, 'POST', `/api/v1/scheduled-runs/${tree.runId}/read`);
    expect(read.json.inboxState).toBe('read');
    expect(
      (await h.api(user, 'GET', '/api/v1/scheduled-runs/inbox')).json.map((item: Json) => item.id),
    ).not.toContain(tree.runId);
    const job = (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${tree.jobId}`)).json;
    expect(job.counts).toMatchObject({ runs: 1, reportedFindings: 1, averageTokens: 1100 });
    const stats = (await h.api(user, 'GET', '/api/v1/scheduled-runs/stats')).json;
    expect(stats.find((row: Json) => row.jobId === tree.jobId).counts.reportedFindings).toBe(1);
  });

  // Bug (what reaches the Inbox): Nothing found filling the Inbox, or a failed or outcome-less run
  // hiding in History where a broken job looks the same as a quiet one.
  test('Nothing found stays out of the Inbox; a failed run and a reply with no outcome line go in', async () => {
    const quiet = await seedRun({ reply: 'Nothing.\nOUTCOME: Nothing found\nASSUMPTIONS: none' });
    const silent = await seedRun({ reply: 'All fine, I think.' });
    const broken = await seedRun({
      reply: '',
      outcome: 'failed',
      error: 'The API answered overloaded',
    });
    await settle(LATER);
    expect(await runView(quiet.runId)).toMatchObject({
      outcome: 'nothingFound',
      inboxState: null,
      assumptions: [],
    });
    expect(await runView(silent.runId)).toMatchObject({
      outcome: 'unreported',
      inboxState: 'open',
    });
    expect(await runView(broken.runId)).toMatchObject({
      outcome: 'failed',
      error: 'The API answered overloaded',
      inboxState: 'open',
    });
    expect((await h.api(user, 'POST', `/api/v1/scheduled-runs/${quiet.runId}/read`)).status).toBe(
      409,
    );
    const nothing = await h.api(user, 'GET', '/api/v1/scheduled-runs?outcome=nothingFound');
    expect(nothing.json.map((row: Json) => row.id)).toContain(quiet.runId);
  });

  // Bug: a run settled while a child of the tree still runs, or in the moment between a child's
  // end and the dispatcher's wake-up; totals frozen before the child's spend.
  test('a run stays open while a session of its tree is running, and for one sweep after the last end', async () => {
    const open = await seedRun({ reply: 'OUTCOME: Nothing found' }, { childRunOpen: true });
    await settle(LATER);
    expect(await runView(open.runId)).toMatchObject({
      phase: 'running',
      outcome: null,
      agentCount: 2,
      totalTokens: 1100,
    });

    const fresh = await seedRun({ reply: 'OUTCOME: Nothing found' });
    await settle(new Date(FINISHED_AT.getTime() + 10_000));
    expect((await runView(fresh.runId)).phase).toBe('running');
    await settle(new Date(FINISHED_AT.getTime() + 31_000));
    expect((await runView(fresh.runId)).phase).toBe('settled');
  });
});
