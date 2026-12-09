import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { delegateClosure } from '../modules/org/reach';
import { deleteJob, updateJob } from '../modules/scheduler/jobs';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { callerOf, SCHEDULER_TOOLS, stubRunner } from './schedulerToolsWorld';
import type { Call } from './schedulerToolsWorld';

// oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
type Json = any;

const AGENT_NAMES = [
  'Lead',
  'Mid',
  'Worker',
  'Deep',
  'Sibling',
  'Consulted',
  'Loner',
  'Ping',
  'Pong',
  'Pang',
] as const;
type AgentName = (typeof AGENT_NAMES)[number];

let h: Harness;
let user = 0;
let stranger = 0;
let project = 0;
let workerOnlyProject = 0;
let strangerAgent = 0;
const agents = {} as Record<AgentName, number>;
const callerRuns = new Map<AgentName, Promise<Call>>();

const callAs = async (name: AgentName, ...args: Parameters<Call>): Promise<string> => {
  let caller = callerRuns.get(name);
  if (caller === undefined) {
    caller = callerOf(h, user, agents[name], project);
    callerRuns.set(name, caller);
  }
  return (await caller)(...args);
};

const REFUSED_REACH = 'not you or an agent your delegate lines reach';

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  [user, stranger] = await Promise.all([h.newUser(), h.newUser()]);
  await Promise.all([h.newAccount(user), h.newAccount(stranger)]);
  project = await h.newProject(user, 'Shop');
  workerOnlyProject = await h.newProject(user, 'Worker only');
  const strangerProject = await h.newProject(stranger, 'Theirs');
  const [strangerAgentId, ...ids] = await Promise.all([
    h.newAgent(stranger, { name: 'Theirs', projectIds: [strangerProject] }),
    ...AGENT_NAMES.map(async (name) =>
      h.newAgent(user, {
        name,
        tools: ['Read', ...SCHEDULER_TOOLS],
        projectIds: name === 'Worker' ? [project, workerOnlyProject] : [project],
      }),
    ),
  ]);
  strangerAgent = strangerAgentId;
  AGENT_NAMES.forEach((name, index) => {
    agents[name] = ids[index] ?? 0;
  });

  const seats = {} as Record<AgentName, number>;
  await Promise.all(
    AGENT_NAMES.filter((name) => name !== 'Loner').map(async (name) => {
      seats[name] = await h.newSeat(user, agents[name]);
    }),
  );
  const line = async (from: AgentName, to: AgentName, kind?: 'consult'): Promise<void> => {
    await h.newLine(user, seats[from], seats[to], kind);
  };
  await Promise.all([
    line('Lead', 'Mid'),
    line('Lead', 'Sibling'),
    line('Mid', 'Worker'),
    line('Worker', 'Deep'),
    line('Mid', 'Consulted', 'consult'),
    line('Ping', 'Pong'),
    line('Pong', 'Ping'),
    line('Ping', 'Pang'),
  ]);
});

afterAll(async () => {
  await h.stop();
});

const names = (ids: Set<number>): Array<string> =>
  AGENT_NAMES.filter((name) => ids.has(agents[name])).toSorted();

const jobOf = async (
  target: AgentName,
  fields: Record<string, unknown> = {},
  owner = user,
): Promise<Json> => {
  const created = await h.api(owner, 'POST', '/api/v1/scheduled-jobs', {
    name: `Job ${crypto.randomUUID().slice(0, 8)}`,
    agentId: agents[target],
    projectId: project,
    brief: 'Look around.',
    schedule: { kind: 'daily', time: '09:00' },
    timeZone: 'Europe/London',
    ...fields,
  });
  expect(created.status).toBe(201);
  return created.json;
};

const stored = async (jobId: number): Promise<Json> =>
  (await h.api(user, 'GET', `/api/v1/scheduled-jobs/${jobId}`)).json;

const runsOf = async (jobId: number): Promise<Array<Json>> =>
  (await h.api(user, 'GET', `/api/v1/scheduled-runs?jobId=${jobId}`)).json;

describe('High authz: the agents a caller reaches (not one level deep, no consult or upward line, an unseated agent only itself, ends on a loop)', () => {
  test.each([
    ['Lead', ['Deep', 'Lead', 'Mid', 'Sibling', 'Worker']],
    ['Mid', ['Deep', 'Mid', 'Worker']],
    ['Worker', ['Deep', 'Worker']],
    ['Deep', ['Deep']],
    ['Consulted', ['Consulted']],
    ['Loner', ['Loner']],
    ['Ping', ['Pang', 'Ping', 'Pong']],
    ['Pong', ['Pang', 'Ping', 'Pong']],
  ] as const)('%s reaches exactly %j', async (caller, reached) => {
    expect(names(await delegateClosure(user, agents[caller]))).toEqual([...reached]);
  });

  test('High authz: another user’s chart never leaks into the closure, so their agent reaches only itself', async () => {
    expect(await delegateClosure(stranger, strangerAgent)).toEqual(new Set([strangerAgent]));
  });
});

type Operation = 'create' | 'update' | 'delete' | 'run now';
const OPERATIONS: ReadonlyArray<Operation> = ['create', 'update', 'delete', 'run now'];

interface Row {
  caller: AgentName;
  target: AgentName;
  allowed: boolean;
  because: string;
  operations: ReadonlyArray<Operation>;
}

const ROWS: ReadonlyArray<Row> = [
  { caller: 'Mid', target: 'Mid', allowed: true, because: 'itself', operations: ['update'] },
  {
    caller: 'Mid',
    target: 'Worker',
    allowed: true,
    because: 'a direct delegate',
    operations: ['update'],
  },
  { caller: 'Mid', target: 'Deep', allowed: true, because: 'depth 2', operations: ['update'] },
  { caller: 'Lead', target: 'Deep', allowed: true, because: 'depth 3', operations: OPERATIONS },
  {
    caller: 'Loner',
    target: 'Loner',
    allowed: true,
    because: 'unseated, itself',
    operations: ['update'],
  },
  {
    caller: 'Ping',
    target: 'Pang',
    allowed: true,
    because: 'through a loop',
    operations: ['update'],
  },
  {
    caller: 'Pong',
    target: 'Pang',
    allowed: true,
    because: 'through a loop, from the other side',
    operations: ['update'],
  },
  {
    caller: 'Mid',
    target: 'Sibling',
    allowed: false,
    because: 'a sibling',
    operations: OPERATIONS,
  },
  {
    caller: 'Mid',
    target: 'Lead',
    allowed: false,
    because: 'its own lead (up)',
    operations: ['update'],
  },
  {
    caller: 'Lead',
    target: 'Consulted',
    allowed: false,
    because: 'a consult line, never followed',
    operations: ['update'],
  },
  {
    caller: 'Mid',
    target: 'Consulted',
    allowed: false,
    because: 'a consult line',
    operations: ['update'],
  },
  {
    caller: 'Loner',
    target: 'Mid',
    allowed: false,
    because: 'unseated reaches no one',
    operations: ['update'],
  },
  {
    caller: 'Deep',
    target: 'Worker',
    allowed: false,
    because: 'up from the bottom',
    operations: ['update'],
  },
  {
    caller: 'Pang',
    target: 'Ping',
    allowed: false,
    because: 'up from a loop’s leaf',
    operations: ['update'],
  },
];

const attempt = async (
  operation: Operation,
  row: Row,
): Promise<{ text: string; settled: () => Promise<void>; refused: () => Promise<void> }> => {
  const call = async (...args: Parameters<Call>): Promise<string> => callAs(row.caller, ...args);
  if (operation === 'create') {
    const name = `Created ${crypto.randomUUID().slice(0, 8)}`;
    const text = await call('create_scheduled_job', {
      name,
      agentId: agents[row.target],
      projectId: project,
      brief: 'Look around.',
      schedule: { kind: 'daily', time: '09:00' },
      timeZone: 'Europe/London',
    });
    const mine = async (): Promise<Array<Json>> =>
      ((await h.api(user, 'GET', '/api/v1/scheduled-jobs')).json as Array<Json>).filter(
        (job) => job.name === name,
      );
    return {
      text,
      settled: async () => {
        expect(await mine()).toMatchObject([{ agentId: agents[row.target] }]);
      },
      refused: async () => {
        expect(await mine()).toHaveLength(0);
      },
    };
  }
  const job = await jobOf(row.target);
  if (operation === 'update') {
    const text = await call('update_scheduled_job', { jobId: job.id, name: 'Renamed' });
    return {
      text,
      settled: async () => {
        expect((await stored(job.id)).name).toBe('Renamed');
      },
      refused: async () => {
        expect((await stored(job.id)).name).toBe(job.name);
      },
    };
  }
  if (operation === 'delete') {
    const text = await call('delete_scheduled_job', { jobId: job.id });
    return {
      text,
      settled: async () => {
        expect((await h.api(user, 'GET', `/api/v1/scheduled-jobs/${job.id}`)).status).toBe(404);
      },
      refused: async () => {
        expect((await stored(job.id)).id).toBe(job.id);
      },
    };
  }
  const text = await call('run_scheduled_job_now', { jobId: job.id });
  return {
    text,
    settled: async () => {
      expect(await runsOf(job.id)).toHaveLength(1);
    },
    refused: async () => {
      expect(await runsOf(job.id)).toHaveLength(0);
    },
  };
};

const SUCCESS_START: Record<Operation, string> = {
  create: 'Created.',
  update: 'Saved.',
  delete: 'Deleted job',
  'run now': 'Started.',
};
const REFUSAL_START: Record<Operation, string> = {
  create: 'Create refused',
  update: 'Change refused',
  delete: 'Delete refused',
  'run now': 'Run refused',
};

describe('High authz: a write is for the caller’s own reach (a check skipped for one operation, run one level deep, or letting through a sibling, a lead, a consult line or an unseated agent; a refusal changes nothing and names why)', () => {
  for (const row of ROWS) {
    for (const operation of row.operations) {
      test(`High authz: ${row.caller} ${operation} a job of ${row.target} (${row.because}): ${row.allowed ? 'allowed' : 'refused'}`, async () => {
        const result = await attempt(operation, row);
        if (row.allowed) {
          expect(result.text.startsWith(SUCCESS_START[operation])).toBe(true);
          await result.settled();
        } else {
          expect(result.text.startsWith(REFUSAL_START[operation])).toBe(true);
          expect(result.text).toContain(REFUSED_REACH);
          expect(result.text).toContain(`agent #${agents[row.target]} ${row.target}`);
          await result.refused();
        }
      });
    }
  }
});

describe('High authz: changing the agent of a job checks both ends', () => {
  test('only the job’s current agent checked: a job in reach cannot be handed to an agent out of reach', async () => {
    const job = await jobOf('Worker');
    const text = await callAs('Mid', 'update_scheduled_job', {
      jobId: job.id,
      agentId: agents.Sibling,
    });
    expect(text).toContain(`Job ${job.id} would go to agent #${agents.Sibling} Sibling`);
    expect(text).toContain(REFUSED_REACH);
    expect((await stored(job.id)).agentId).toBe(agents.Worker);
  });

  test('only the new agent checked: a job out of reach cannot be pulled to an agent in reach', async () => {
    const job = await jobOf('Sibling');
    const text = await callAs('Mid', 'update_scheduled_job', {
      jobId: job.id,
      agentId: agents.Worker,
    });
    expect(text).toContain(`Job ${job.id} belongs to agent #${agents.Sibling} Sibling`);
    expect((await stored(job.id)).agentId).toBe(agents.Sibling);
  });

  test('a job moves between two agents in reach', async () => {
    const job = await jobOf('Worker');
    const text = await callAs('Mid', 'update_scheduled_job', {
      jobId: job.id,
      agentId: agents.Deep,
    });
    expect(text.startsWith('Saved.')).toBe(true);
    expect((await stored(job.id)).agentId).toBe(agents.Deep);
  });

  test('project check run only when the project changes: an agent-only change to an agent without the job’s project is refused', async () => {
    const job = await jobOf('Worker', { projectId: workerOnlyProject });
    const text = await callAs('Mid', 'update_scheduled_job', {
      jobId: job.id,
      agentId: agents.Deep,
    });
    expect(text).toContain('projectId: That project is not attached to the agent');
    expect(await stored(job.id)).toMatchObject({
      agentId: agents.Worker,
      projectId: workerOnlyProject,
    });
  });

  test('a create for another user’s agent reaches the store: refused, and the agent’s name stays unsaid', async () => {
    const text = await callAs('Mid', 'create_scheduled_job', {
      name: 'Theirs',
      agentId: strangerAgent,
      projectId: null,
      brief: 'Look around.',
      schedule: { kind: 'daily', time: '09:00' },
      timeZone: 'Europe/London',
    });
    expect(text.startsWith('Create refused')).toBe(true);
    expect(text).toContain(REFUSED_REACH);
    expect(text).not.toContain('Theirs');
  });
});

describe('High authz: another user’s job answers as missing, never as a reach refusal that confirms it exists', () => {
  test.each([
    ['read_scheduled_job', {}],
    ['update_scheduled_job', { name: 'Taken' }],
    ['delete_scheduled_job', {}],
    ['run_scheduled_job_now', {}],
  ] as const)('%s answers that the job does not exist', async (tool, fields) => {
    const theirs = await h.api(stranger, 'POST', '/api/v1/scheduled-jobs', {
      name: 'Theirs',
      agentId: strangerAgent,
      projectId: null,
      brief: 'Look around.',
      schedule: { kind: 'daily', time: '09:00' },
      timeZone: 'Europe/London',
    });
    const text = await callAs('Lead', tool, { jobId: theirs.json.id, ...fields });
    expect(text).toContain('No such scheduled job');
    expect(text).not.toContain(REFUSED_REACH);
    expect(
      (await h.api(stranger, 'GET', `/api/v1/scheduled-jobs/${theirs.json.id}`)).json,
    ).toMatchObject({ name: 'Theirs' });
  });
});

describe('High authz: the check runs inside the store’s write (guard skipped, or its refusal swallowed)', () => {
  test('an update whose guard refuses changes nothing, and the guard sees the stored agent', async () => {
    const job = await jobOf('Worker');
    const seen: Array<{ before: number; after: number }> = [];
    await expect(
      updateJob(
        user,
        job.id,
        { name: 'Guarded', agentId: agents.Deep },
        {
          guard: async (agentIds) => {
            seen.push(agentIds);
            return Promise.reject(new Error('refused by the guard'));
          },
        },
      ),
    ).rejects.toThrow('refused by the guard');
    expect(seen).toEqual([{ before: agents.Worker, after: agents.Deep }]);
    expect(await stored(job.id)).toMatchObject({ name: job.name, agentId: agents.Worker });
  });

  test('a delete whose guard refuses leaves the job', async () => {
    const job = await jobOf('Worker');
    await expect(
      deleteJob(user, job.id, async () => Promise.reject(new Error('refused by the guard'))),
    ).rejects.toThrow('refused by the guard');
    expect((await stored(job.id)).id).toBe(job.id);
  });

  test('a run now whose guard refuses starts nothing', async () => {
    const { runNow } = await import('../modules/scheduler/runNow');
    const job = await jobOf('Worker');
    await expect(
      runNow(user, job.id, async () => Promise.reject(new Error('refused by the guard'))),
    ).rejects.toThrow('refused by the guard');
    expect(await runsOf(job.id)).toHaveLength(0);
  });
});
