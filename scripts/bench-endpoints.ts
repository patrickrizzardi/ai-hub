import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { QueryTypes } from 'sequelize';
import type { SshUntil } from '../shared/validation/SshAccess';
import { createSession } from '../server/modules/auth/sessions';
import Secret from '../server/database/models/Secret';
import { activeKeyring, seal } from '../server/modules/secrets/crypto';
import { proposeChange } from '../server/modules/library/changePropose';
import { sequelize } from '../server/database/models';
import { noteMeasureFailure } from '../server/modules/claude/context/measureCooldown';
import { findAgentListView } from '../server/modules/library/agentStatus';
import { AGENT_NICENESS } from '../server/modules/sandbox/bwrap';
import { createApp } from '../server/transport/app';

const SHELL_PATHS = [
  '/auth/me',
  '/plan-limits',
  '/agents',
  '/rules',
  '/runbooks',
  '/projects',
  '/roles',
  '/pause-all',
  '/library-changes?status=all',
  '/board/waiting',
  '/note-cleanups?status=open',
  '/scheduled-runs/inbox?state=open',
  '/lessons',
];

interface Page {
  name: string;
  paths: Array<string>;
}

const LAG_TICK_MS = 10;
const LAG_REPORT_MS = 25;

const argumentOf = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  const value = at === -1 ? undefined : process.argv[at + 1];
  return value ?? fallback;
};

const percentile = (values: Array<number>, fraction: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
};

const round = (value: number): number => Math.round(value * 10) / 10;

const waitingForCoreMs = (): number => {
  const [, waitingNs] = readFileSync('/proc/self/schedstat', 'utf8').trim().split(' ');
  return Number(waitingNs) / 1e6;
};

interface Probe {
  queries: number;
  queryMs: number;
  statements: Map<string, number>;
  lagSamples: Array<{ at: number; lagMs: number }>;
  poolWaitingMax: number;
}

const probe: Probe = {
  queries: 0,
  queryMs: 0,
  statements: new Map(),
  lagSamples: [],
  poolWaitingMax: 0,
};

const normalise = (sql: string): string =>
  sql
    .replace(/\s+/g, ' ')
    .replace(/'[^']*'/g, "'?'")
    .replace(/\b\d+\b/g, 'N')
    .slice(0, 160);

const instrumentQueries = (): void => {
  const original = sequelize.query.bind(sequelize) as (...args: Array<unknown>) => Promise<unknown>;
  (sequelize as unknown as { query: typeof original }).query = async (
    ...args
  ): Promise<unknown> => {
    const started = performance.now();
    const [first] = args;
    const text = typeof first === 'string' ? first : ((first as { query?: string }).query ?? '');
    const key = normalise(text);
    probe.queries += 1;
    probe.statements.set(key, (probe.statements.get(key) ?? 0) + 1);
    try {
      return await original(...args);
    } finally {
      probe.queryMs += performance.now() - started;
    }
  };
};

const startLagSampler = (): void => {
  let expected = performance.now() + LAG_TICK_MS;
  setInterval(() => {
    const now = performance.now();
    probe.lagSamples.push({ at: now, lagMs: Math.max(0, now - expected) });
    const { pool } = sequelize.connectionManager as unknown as { pool: { waiting: number } };
    probe.poolWaitingMax = Math.max(probe.poolWaitingMax, pool.waiting);
    expected = now + LAG_TICK_MS;
  }, LAG_TICK_MS);
};

interface Measured {
  label: string;
  status: number;
  wallMs: number;
  bytes: number;
  queries: number;
  queryMs: number;
  cpuMs: number;
  coreWaitMs: number;
  maxLagMs: number;
  statements: Map<string, number>;
}

const measureOne = async (
  label: string,
  run: () => Promise<{ status: number; bytes: number }>,
): Promise<Measured> => {
  const queriesBefore = probe.queries;
  const queryMsBefore = probe.queryMs;
  const statementsBefore = new Map(probe.statements);
  const lagBefore = probe.lagSamples.length;
  const cpuBefore = process.cpuUsage();
  const waitBefore = waitingForCoreMs();
  const started = performance.now();
  const { status, bytes } = await run();
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuBefore);
  const statements = new Map<string, number>();
  for (const [key, count] of probe.statements) {
    const delta = count - (statementsBefore.get(key) ?? 0);
    if (delta > 0) statements.set(key, delta);
  }
  return {
    label,
    status,
    wallMs,
    bytes,
    queries: probe.queries - queriesBefore,
    queryMs: probe.queryMs - queryMsBefore,
    cpuMs: (cpu.user + cpu.system) / 1000,
    coreWaitMs: waitingForCoreMs() - waitBefore,
    maxLagMs: Math.max(0, ...probe.lagSamples.slice(lagBefore).map(({ lagMs }) => lagMs)),
    statements,
  };
};

interface Summary {
  label: string;
  runs: number;
  status: number;
  wallP50: number;
  wallP95: number;
  kib: number;
  queries: number;
  queryMs: number;
  cpuMs: number;
  coreWaitMs: number;
  maxLagMs: number;
  topStatements: Array<string>;
}

const summarise = (label: string, measures: Array<Measured>): Summary => {
  const mean = (pick: (measured: Measured) => number): number =>
    round(measures.reduce((sum, measured) => sum + pick(measured), 0) / measures.length);
  const totals = new Map<string, number>();
  for (const { statements } of measures) {
    for (const [key, count] of statements) totals.set(key, (totals.get(key) ?? 0) + count);
  }
  return {
    label,
    runs: measures.length,
    status: measures[0]?.status ?? 0,
    wallP50: round(
      percentile(
        measures.map(({ wallMs }) => wallMs),
        0.5,
      ),
    ),
    wallP95: round(
      percentile(
        measures.map(({ wallMs }) => wallMs),
        0.95,
      ),
    ),
    kib: mean(({ bytes }) => bytes / 1024),
    queries: mean(({ queries }) => queries),
    queryMs: mean(({ queryMs }) => queryMs),
    cpuMs: mean(({ cpuMs }) => cpuMs),
    coreWaitMs: mean(({ coreWaitMs }) => coreWaitMs),
    maxLagMs: round(Math.max(...measures.map(({ maxLagMs }) => maxLagMs))),
    topStatements: [...totals.entries()]
      .sort((first, second) => second[1] - first[1])
      .slice(0, 3)
      .map(([key, count]) => `${round(count / measures.length)}x ${key}`),
  };
};

const printSummaries = (title: string, summaries: Array<Summary>): void => {
  console.log(`\n== ${title}`);
  console.log('p50ms  p95ms  KiB    sql  sqlMs  cpuMs  coreWaitMs  lagMax  status  request');
  for (const summary of summaries) {
    console.log(
      [
        String(summary.wallP50).padStart(6),
        String(summary.wallP95).padStart(6),
        String(summary.kib).padStart(6),
        String(summary.queries).padStart(4),
        String(summary.queryMs).padStart(6),
        String(summary.cpuMs).padStart(6),
        String(summary.coreWaitMs).padStart(11),
        String(summary.maxLagMs).padStart(7),
        String(summary.status).padStart(6),
        ` ${summary.label}`,
      ].join(' '),
    );
  }
};

const fetchPath = async (
  baseUrl: string,
  cookie: string,
  path: string,
): Promise<{ status: number; bytes: number }> => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, { headers: { cookie } });
  const body = await response.arrayBuffer();
  return { status: response.status, bytes: body.byteLength };
};

const idOf = (row: Record<string, unknown> | undefined): string | undefined => {
  const id = row?.['id'];
  return typeof id === 'number' || typeof id === 'string' ? String(id) : undefined;
};

const firstRow = async (sql: string): Promise<Record<string, unknown> | undefined> => {
  const rows = await sequelize.query<Record<string, unknown>>(sql, { type: QueryTypes.SELECT });
  return rows[0];
};

const buildPages = async (userId: number): Promise<Array<Page>> => {
  const session = await firstRow(
    `SELECT s."id" FROM "sessions" s WHERE s."userId" = ${userId}
     ORDER BY (SELECT count(*) FROM "sessionMessages" m WHERE m."sessionId" = s."id") DESC LIMIT 1`,
  );
  const project = await firstRow(`SELECT "id" FROM "projects" WHERE "userId" = ${userId} LIMIT 1`);
  const change = await firstRow(
    `SELECT "id" FROM "libraryChanges" WHERE "userId" = ${userId} ORDER BY "id" DESC LIMIT 1`,
  );
  const sessionId = idOf(session) ?? '';
  const newestIds = (
    await sequelize.query<{ id: string }>(
      `SELECT "id" FROM "sessions" WHERE "userId" = ${userId} ORDER BY "updatedAt" DESC LIMIT 20`,
      { type: QueryTypes.SELECT },
    )
  ).map(({ id }) => id);
  const projectId = idOf(project);
  const changeId = idOf(change);
  return [
    { name: 'app shell only (every page)', paths: SHELL_PATHS },
    {
      name: 'sessions list',
      paths: [...SHELL_PATHS, '/sessions?topLevel=true', '/sessions'],
    },
    {
      name: 'sessions bounded reads',
      paths: [
        ...SHELL_PATHS,
        '/sessions?running=true',
        '/sessions?limit=50',
        `/sessions?ids=${newestIds.join(',')}`,
        `/sessions?ids=${newestIds.slice(0, 3).join(',')}&ancestors=true`,
      ],
    },
    {
      name: 'session view',
      paths: [
        ...SHELL_PATHS,
        '/sessions?topLevel=true',
        `/sessions/${sessionId}`,
        `/sessions/${sessionId}/messages?limit=1000`,
        `/sessions/${sessionId}/messages?limit=1000&after=999`,
        `/sessions/${sessionId}/messages?limit=1000&after=4999`,
        `/sessions/${sessionId}/tree`,
        `/sessions/${sessionId}/handover-receivers`,
        `/sessions/${sessionId}/checklist`,
        `/sessions/${sessionId}/artifacts`,
        `/sessions/${sessionId}/files`,
        `/sessions/${sessionId}/images`,
        `/sessions/${sessionId}/questions`,
        `/sessions/${sessionId}/ssh-access-requests`,
        `/sessions/${sessionId}/pulls`,
      ],
    },
    { name: 'library', paths: [...SHELL_PATHS, '/mcp-servers'] },
    {
      name: 'projects',
      paths: [
        ...SHELL_PATHS,
        ...(projectId === undefined
          ? []
          : [
              `/projects/${projectId}/live`,
              `/projects/${projectId}/pulls`,
              `/projects/${projectId}/auto-merge-readiness`,
              `/projects/${projectId}/toolchains`,
              `/projects/${projectId}/toolchains/missing`,
            ]),
      ],
    },
    {
      name: 'inbox',
      paths: [
        ...SHELL_PATHS,
        '/accounts',
        '/sessions',
        '/note-cleanups?status=decided',
        '/scheduled-runs/inbox?state=read',
        '/rule-sync/unimportable',
        '/rule-sync/conflicts',
        ...(changeId === undefined
          ? []
          : [`/library-changes/${changeId}`, `/library-changes/${changeId}/reach`]),
      ],
    },
  ];
};

const runSequential = async (
  baseUrl: string,
  cookie: string,
  pages: Array<Page>,
  reps: number,
): Promise<Array<Summary>> => {
  const unique = [...new Set(pages.flatMap(({ paths }) => paths))];
  const summaries: Array<Summary> = [];
  for (const path of unique) {
    await fetchPath(baseUrl, cookie, path);
    const measures: Array<Measured> = [];
    for (let rep = 0; rep < reps; rep += 1) {
      measures.push(await measureOne(path, async () => fetchPath(baseUrl, cookie, path)));
    }
    summaries.push(summarise(path, measures));
  }
  printSummaries('each request alone, warm', summaries);
  return summaries;
};

const runParallel = async (
  { baseUrl, cookie }: { baseUrl: string; cookie: string },
  pages: Array<Page>,
  concurrencies: Array<number>,
  reps: number,
): Promise<Array<Summary>> => {
  const summaries: Array<Summary> = [];
  for (const concurrency of concurrencies) {
    for (const page of pages) {
      const measures: Array<Measured> = [];
      for (let rep = 0; rep < reps; rep += 1) {
        measures.push(
          await measureOne(`${page.name} x${concurrency} pages at once`, async () => {
            const results = await Promise.all(
              Array.from({ length: concurrency }, async () =>
                Promise.all(page.paths.map(async (path) => fetchPath(baseUrl, cookie, path))),
              ),
            );
            const flat = results.flat();
            return {
              status: flat.every(({ status }) => status < 400) ? 200 : 500,
              bytes: flat.reduce((sum, { bytes }) => sum + bytes, 0),
            };
          }),
        );
      }
      summaries.push(summarise(`${page.name} x${concurrency} pages at once`, measures));
    }
  }
  printSummaries(
    'whole page load, N pages at once (wall = slowest request of the page)',
    summaries,
  );
  return summaries;
};

const postDecision = async (
  baseUrl: string,
  cookie: string,
  id: number,
  how: 'approve' | 'reject',
): Promise<{ status: number; bytes: number }> => {
  const response = await fetch(`${baseUrl}/api/v1/library-changes/${id}/${how}`, {
    method: 'POST',
    headers: {
      cookie,
      origin: Bun.env['WS_ALLOWED_ORIGINS']?.split(',')[0] ?? '',
      'content-type': 'application/json',
    },
    body: '{}',
  });
  const body = await response.arrayBuffer();
  return { status: response.status, bytes: body.byteLength };
};

const REFETCH_AFTER_DECISION = [
  '/library-changes?status=all',
  '/agents',
  '/rules',
  '/runbooks',
  '/roles',
  '/projects',
];

interface DecisionFilers {
  agentId: number;
  fileRule: (tag: string) => Promise<number>;
  fileAgentEdit: (tag: string) => Promise<number>;
  openCardId: number;
  fileSsh: (until: SshUntil) => (tag: string) => Promise<number>;
}

const decisionFilers = async (userId: number): Promise<DecisionFilers> => {
  const agent = await firstRow(
    `SELECT "id" FROM "agents" WHERE "userId" = ${userId} ORDER BY "id" LIMIT 1`,
  );
  const agentId = Number(agent?.['id']);
  const proposer = { userId, agentId: null, sessionId: null };
  const fileRule = async (tag: string): Promise<number> =>
    (
      await proposeChange(proposer, {
        kind: 'rule',
        targetId: null,
        reason: `bench ${tag}`,
        fields: {
          name: `bench-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          description: 'bench rule',
          content: 'bench content',
          trigger: 'ALWAYS',
        },
      })
    ).entry.id;
  const fileAgentEdit = async (tag: string): Promise<number> =>
    (
      await proposeChange(proposer, {
        kind: 'agent',
        targetId: agentId,
        reason: `bench ${tag}`,
        fields: { description: `bench edit ${tag} ${Date.now()} ${Math.random()}` },
      })
    ).entry.id;
  const openCard = await firstRow(
    `SELECT "id" FROM "tasks" WHERE "userId" = ${userId} AND "status" NOT IN ('done', 'cancelled') ORDER BY "id" DESC LIMIT 1`,
  );
  const openCardId = Number(openCard?.['id']);
  const fileSsh =
    (until: SshUntil) =>
    async (tag: string): Promise<number> =>
      (
        await proposeChange(proposer, {
          kind: 'sshAccess',
          targetId: null,
          reason: `bench ${tag}`,
          fields: { agentId, until, level: 'admin', chatUntil: null },
        })
      ).entry.id;
  return { agentId, fileRule, fileAgentEdit, openCardId, fileSsh };
};

const runDecisions = async (
  baseUrl: string,
  cookie: string,
  userId: number,
  reps: number,
): Promise<Array<Summary>> => {
  const { fileRule, fileAgentEdit, openCardId, fileSsh } = await decisionFilers(userId);
  const summaries: Array<Summary> = [];
  const decisions: Array<readonly [string, (tag: string) => Promise<number>]> = [
    ['approve a rule create', fileRule],
    ['approve an agent update', fileAgentEdit],
    ['approve SSH access for hours', fileSsh({ kind: 'hours', hours: 1 })],
    ...(Number.isInteger(openCardId)
      ? [
          [
            'approve SSH access until a card',
            fileSsh({ kind: 'task', taskId: openCardId }),
          ] as const,
        ]
      : []),
  ];
  for (const [name, file] of decisions) {
    const measures: Array<Measured> = [];
    for (let rep = 0; rep < reps; rep += 1) {
      const id = await file('approve');
      measures.push(
        await measureOne(name, async () => postDecision(baseUrl, cookie, id, 'approve')),
      );
    }
    summaries.push(summarise(`POST /library-changes/:id/approve (${name})`, measures));
  }
  const rejects: Array<Measured> = [];
  for (let rep = 0; rep < reps; rep += 1) {
    const id = await fileRule('reject');
    rejects.push(
      await measureOne('reject', async () => postDecision(baseUrl, cookie, id, 'reject')),
    );
  }
  summaries.push(summarise('POST /library-changes/:id/reject (rule create)', rejects));
  const refetches: Array<Measured> = [];
  for (let rep = 0; rep < reps; rep += 1) {
    refetches.push(
      await measureOne('refetch', async () => {
        const results = await Promise.all(
          REFETCH_AFTER_DECISION.map(async (path) => fetchPath(baseUrl, cookie, path)),
        );
        return { status: 200, bytes: results.reduce((sum, { bytes }) => sum + bytes, 0) };
      }),
    );
  }
  summaries.push(summarise('client refetch after a decision (6 GETs at once)', refetches));
  printSummaries('Inbox decisions (written rows are the copy’s own)', summaries);
  return summaries;
};

const WITHOUT = argumentOf('without', '')
  .split(',')
  .filter((path) => path !== '');
const LOAD_PAGE_PATHS = [...SHELL_PATHS, '/sessions?topLevel=true', '/sessions'].filter(
  (path) => !WITHOUT.includes(path),
);

const runLoadedDecisions = async (
  { baseUrl, cookie, userId }: { baseUrl: string; cookie: string; userId: number },
  concurrencies: Array<number>,
  reps: number,
): Promise<Array<Summary>> => {
  const { fileSsh } = await decisionFilers(userId);
  const fileHours = fileSsh({ kind: 'hours', hours: 1 });
  const summaries: Array<Summary> = [];
  for (const concurrency of concurrencies) {
    const traffic = { loading: true };
    const loaders = Array.from({ length: concurrency }, async () => {
      while (traffic.loading) {
        await Promise.all(LOAD_PAGE_PATHS.map(async (path) => fetchPath(baseUrl, cookie, path)));
      }
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1500);
    });
    const measures: Array<Measured> = [];
    for (let rep = 0; rep < reps * 2; rep += 1) {
      const id = await fileHours('loaded');
      measures.push(
        await measureOne('approve under load', async () =>
          postDecision(baseUrl, cookie, id, 'approve'),
        ),
      );
    }
    traffic.loading = false;
    await Promise.all(loaders);
    summaries.push(
      summarise(
        `POST approve (SSH access) while ${concurrency} browsers keep reloading shell+sessions${WITHOUT.length === 0 ? '' : ` without ${WITHOUT.join(' ')}`}`,
        measures,
      ),
    );
  }
  printSummaries('Inbox approve under page-load traffic', summaries);
  return summaries;
};

const runAgentPushes = async (userId: number, reps: number): Promise<Array<Summary>> => {
  const { agentId } = await decisionFilers(userId);
  const measures: Array<Measured> = [];
  for (let rep = 0; rep < reps * 2; rep += 1) {
    measures.push(
      await measureOne('agent row push', async () => {
        await findAgentListView(userId, agentId);
        return { status: 200, bytes: 0 };
      }),
    );
  }
  const summaries = [
    summarise('one agent row read for a rowUpdated push (every live flip)', measures),
  ];
  printSummaries('Server-side work per agent going live or idle', summaries);
  return summaries;
};

const startBurners = (count: number, agentPriority: boolean): Array<ReturnType<typeof Bun.spawn>> =>
  Array.from({ length: count }, () =>
    Bun.spawn(
      [
        ...(agentPriority ? ['nice', '-n', String(AGENT_NICENESS)] : []),
        'bun',
        '-e',
        'while (true) { Math.sqrt(Math.random()) }',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    ),
  );

const GCM_TAG_BYTES = 16;

const resealSecretsWithThisKey = async (): Promise<number> => {
  const rows = await Secret.findAll();
  for (const row of rows) {
    const length = Math.max(1, row.ciphertext.length - GCM_TAG_BYTES);
    const stand = Array.from({ length }, () => Math.random().toString(36)[2] ?? 'x').join('');
    const sealed = seal(activeKeyring(), stand, { userId: row.userId, kind: row.kind, id: row.id });
    await Secret.update(sealed, { where: { id: row.id }, silent: true });
  }
  return rows.length;
};

const USAGE =
  'bun scripts/bench-endpoints.ts [--reps 5] [--parallel 1,4,8] [--burn 12 [--burn-at-agent-priority]] [--only sequential,parallel,decide,loaded,push] [--json out.json] [--reseal-secrets] [--without /agents,/sessions] (loaded scenario: leave these paths out of the page traffic to see what each costs). Run it on a copy of the live database: the decide scenario writes.';
if (process.argv.includes('--help')) {
  console.log(USAGE);
  process.exit(0);
}

const only = new Set(argumentOf('only', 'sequential,parallel,decide').split(','));
const reps = Number(argumentOf('reps', '5'));
const concurrencies = argumentOf('parallel', '1,4,8').split(',').map(Number);
const burners = Number(argumentOf('burn', '0'));
const burnersAtAgentPriority = process.argv.includes('--burn-at-agent-priority');

if (process.argv.includes('--reseal-secrets')) {
  console.log(`resealed ${await resealSecretsWithThisKey()} secrets with this process's key`);
}
const app = await createApp({ rateLimitKeyPrefix: `bench:${Date.now()}:` });
await app.listen();
const baseUrl = `http://127.0.0.1:${Bun.env['PORT'] ?? 3200}`;
instrumentQueries();
startLagSampler();
const user = await firstRow(`SELECT "id" FROM "users" ORDER BY "id" LIMIT 1`);
const userId = Number(user?.['id']);
const keepTokenMeasuringPaused = (): void => {
  noteMeasureFailure(userId);
};
keepTokenMeasuringPaused();
setInterval(keepTokenMeasuringPaused, 5000);
const cookie = `hub_session=${await createSession(userId)}`;
const pages = await buildPages(userId);
console.log(
  `database ${Bun.env['POSTGRES_DB']}, user ${userId}, ${reps} reps, ${burners} CPU burners${burnersAtAgentPriority ? ` at nice ${AGENT_NICENESS} (agent priority)` : ' at the hub priority'}, ${new Date().toISOString()}`,
);
const report: Record<string, Array<Summary>> = {};
const burning = startBurners(burners, burnersAtAgentPriority);
if (only.has('sequential')) {
  report['sequential'] = await runSequential(baseUrl, cookie, pages, reps);
}
if (only.has('parallel')) {
  report['parallel'] = await runParallel(
    { baseUrl, cookie },
    pages,
    concurrencies,
    Math.max(2, reps - 2),
  );
}
if (only.has('decide')) report['decide'] = await runDecisions(baseUrl, cookie, userId, reps);
if (only.has('push')) report['push'] = await runAgentPushes(userId, reps);
if (only.has('loaded')) {
  report['loaded'] = await runLoadedDecisions(
    { baseUrl, cookie, userId },
    concurrencies.filter((concurrency) => concurrency > 0),
    reps,
  );
}
for (const burner of burning) burner.kill();
const lagOver = probe.lagSamples.filter(({ lagMs }) => lagMs >= LAG_REPORT_MS);
console.log(
  `\nevent-loop lag over the run: ${lagOver.length} ticks of ${probe.lagSamples.length} lagged ${LAG_REPORT_MS} ms or more, worst ${round(Math.max(0, ...probe.lagSamples.map(({ lagMs }) => lagMs)))} ms; most queries waiting for a pooled connection at once: ${probe.poolWaitingMax}`,
);
const jsonPath = argumentOf('json', '');
if (jsonPath !== '') await Bun.write(jsonPath, JSON.stringify(report, null, 1));
process.exit(0);
