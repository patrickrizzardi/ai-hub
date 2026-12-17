import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { QueryTypes } from 'sequelize';
import { createSession } from '../server/modules/auth/sessions';
import Secret from '../server/database/models/Secret';
import { activeKeyring, seal } from '../server/modules/secrets/crypto';
import { sequelize } from '../server/database/models';
import { noteMeasureFailure } from '../server/modules/claude/context/measureCooldown';

const argumentOf = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return (at === -1 ? undefined : process.argv[at + 1]) ?? fallback;
};

const round = (value: number): number => Math.round(value * 10) / 10;
const percentile = (values: Array<number>, fraction: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
};
const mean = (values: Array<number>): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

const waitingForCoreMs = (): number => {
  const [, waitingNs] = readFileSync('/proc/self/schedstat', 'utf8').trim().split(' ');
  return Number(waitingNs) / 1e6;
};

const probe = { queries: 0, queryMs: 0, lagSamples: [] as Array<number>, poolWaitingMax: 0 };

const instrumentQueries = (): void => {
  const original = sequelize.query.bind(sequelize) as (...args: Array<unknown>) => Promise<unknown>;
  (sequelize as unknown as { query: typeof original }).query = async (
    ...args
  ): Promise<unknown> => {
    const started = performance.now();
    probe.queries += 1;
    try {
      return await original(...args);
    } finally {
      probe.queryMs += performance.now() - started;
    }
  };
};

const LAG_TICK_MS = 10;
const startLagSampler = (): void => {
  let expected = performance.now() + LAG_TICK_MS;
  setInterval(() => {
    const now = performance.now();
    probe.lagSamples.push(Math.max(0, now - expected));
    expected = now + LAG_TICK_MS;
  }, LAG_TICK_MS);
};

interface Measured {
  wallMs: number;
  cpuMs: number;
  coreWaitMs: number;
  queries: number;
  queryMs: number;
  maxLagMs: number;
  bytes: number;
  status: number;
}

const measureOne = async (
  run: () => Promise<{ status: number; bytes: number }>,
): Promise<Measured> => {
  const queriesBefore = probe.queries;
  const queryMsBefore = probe.queryMs;
  const lagBefore = probe.lagSamples.length;
  const cpuBefore = process.cpuUsage();
  const waitBefore = waitingForCoreMs();
  const started = performance.now();
  const { status, bytes } = await run();
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuBefore);
  return {
    wallMs,
    cpuMs: (cpu.user + cpu.system) / 1000,
    coreWaitMs: waitingForCoreMs() - waitBefore,
    queries: probe.queries - queriesBefore,
    queryMs: probe.queryMs - queryMsBefore,
    maxLagMs: Math.max(0, ...probe.lagSamples.slice(lagBefore)),
    bytes,
    status,
  };
};

const HEADER = 'runs  wallP50 wallP95  cpuMs sqlN  sqlMs coreWaitMs lagMax  KiB status label';
const line = (label: string, measures: Array<Measured>): string =>
  [
    String(measures.length).padStart(4),
    String(
      round(
        percentile(
          measures.map(({ wallMs }) => wallMs),
          0.5,
        ),
      ),
    ).padStart(8),
    String(
      round(
        percentile(
          measures.map(({ wallMs }) => wallMs),
          0.95,
        ),
      ),
    ).padStart(7),
    String(round(mean(measures.map(({ cpuMs }) => cpuMs)))).padStart(7),
    String(round(mean(measures.map(({ queries }) => queries)))).padStart(5),
    String(round(mean(measures.map(({ queryMs }) => queryMs)))).padStart(6),
    String(round(mean(measures.map(({ coreWaitMs }) => coreWaitMs)))).padStart(10),
    String(round(Math.max(...measures.map(({ maxLagMs }) => maxLagMs)))).padStart(6),
    String(round(mean(measures.map(({ bytes }) => bytes / 1024)))).padStart(6),
    String(measures[0]?.status ?? 0).padStart(6),
    ` ${label}`,
  ].join(' ');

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

const rowsOf = async (sql: string): Promise<Array<Record<string, unknown>>> =>
  sequelize.query<Record<string, unknown>>(sql, { type: QueryTypes.SELECT });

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

const stubGithub = (): void => {
  const original = globalThis.fetch;
  const rtt = Number(argumentOf('github-rtt-ms', '0'));
  const bodyChars = Number(argumentOf('pr-body-chars', '1500'));
  const openCount = Number(argumentOf('open-prs', '8'));
  const pullOf = (number: number, closed: boolean): Record<string, unknown> => ({
    number,
    state: closed ? 'closed' : 'open',
    draft: false,
    title: `PR ${number} perf(sessions): something`,
    body: 'x'.repeat(bodyChars),
    html_url: `https://github.com/o/r/pull/${number}`,
    updated_at: '2026-12-16T00:00:00Z',
    merged_at: closed ? '2026-12-16T00:00:00Z' : null,
    closed_at: closed ? '2026-12-16T00:00:00Z' : null,
    labels: [],
    head: { sha: 'a'.repeat(40), ref: `branch-${number}`, repo: { full_name: 'o/r' } },
    base: { ref: 'main' },
  });
  globalThis.fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : String((input as { url?: string }).url ?? input);
    if (!url.startsWith('https://api.github.com/repos/') || !url.includes('/pulls?')) {
      return original(input as never, init);
    }
    if (rtt > 0) await new Promise((resolve) => setTimeout(resolve, rtt));
    const parsed = new URL(url);
    const closed = parsed.searchParams.get('state') === 'closed';
    const page = Number(parsed.searchParams.get('page') ?? '1');
    const etag = `"page-${closed ? 'c' : 'o'}${page}"`;
    const headers = new Headers({ etag, 'x-ratelimit-remaining': '4000' });
    if (closed && page < 3) {
      headers.set(
        'link',
        `<https://api.github.com${parsed.pathname}?state=closed&per_page=100&page=${page + 1}>; rel="next"`,
      );
    }
    const sent = new Headers(init?.headers).get('if-none-match');
    if (sent === etag) return new Response(null, { status: 304, headers });
    const count = closed ? 100 : openCount;
    const body = Array.from({ length: count }, (_, at) =>
      pullOf(closed ? 1000 - page * 100 - at : 2000 + at, closed),
    );
    return new Response(JSON.stringify(body), { status: 200, headers });
  }) as typeof fetch;
};

const bootApp = async (): Promise<{ baseUrl: string; cookie: string; userId: number }> => {
  const { createApp } = await import('../server/transport/app');
  if (process.argv.includes('--reseal-secrets')) {
    console.log(`resealed ${await resealSecretsWithThisKey()} secrets`);
  }
  const app = await createApp({ rateLimitKeyPrefix: `spike:${Date.now()}:` });
  await app.listen();
  instrumentQueries();
  startLagSampler();
  const [user] = await rowsOf(`SELECT "id" FROM "users" ORDER BY "id" LIMIT 1`);
  const userId = Number(user?.['id']);
  noteMeasureFailure(userId);
  setInterval(() => {
    noteMeasureFailure(userId);
  }, 5000);
  return {
    baseUrl: `http://127.0.0.1:${Bun.env['PORT'] ?? 3200}`,
    cookie: `hub_session=${await createSession(userId)}`,
    userId,
  };
};

const fetchPath = async (
  { baseUrl, cookie }: { baseUrl: string; cookie: string },
  path: string,
): Promise<{ status: number; bytes: number }> => {
  const response = await fetch(`${baseUrl}/api/v1${path}`, { headers: { cookie } });
  return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
};

interface PickedSession {
  id: string;
  rows: number;
  counted: boolean;
}

const pickSessions = async (userId: number): Promise<Array<PickedSession>> => {
  const recent = await rowsOf(
    `SELECT s."id", (SELECT count(*) FROM "sessionMessages" m WHERE m."sessionId" = s."id")::int AS "rows",
            EXISTS (SELECT 1 FROM "sessionMessages" m WHERE m."sessionId" = s."id" AND m."entryCountVersion" IS NULL) AS "uncounted"
       FROM "sessions" s WHERE s."userId" = ${userId} ORDER BY s."updatedAt" DESC LIMIT 60`,
  );
  return recent.map((row) => ({
    id: String(row['id']),
    rows: Number(row['rows']),
    counted: row['uncounted'] !== true,
  }));
};

const runEndpoints = async (): Promise<void> => {
  const boot = await bootApp();
  stubGithub();
  const reps = Number(argumentOf('reps', '7'));
  const [project] = await rowsOf(
    `SELECT "id" FROM "projects" WHERE "userId" = ${boot.userId} AND "githubUrl" IS NOT NULL ORDER BY "id" LIMIT 1`,
  ).catch(async () =>
    rowsOf(`SELECT "id" FROM "projects" WHERE "userId" = ${boot.userId} ORDER BY "id" LIMIT 1`),
  );
  const projectId = project?.['id'];
  const only = argumentOf('paths', '');
  if (only !== '') {
    for (const path of only.split(',')) {
      await fetchPath(boot, path);
      const measures: Array<Measured> = [];
      for (let rep = 0; rep < reps; rep += 1) {
        measures.push(await measureOne(async () => fetchPath(boot, path)));
      }
      console.log(HEADER);
      console.log(line(path, measures));
    }
    process.exit(0);
  }
  const picked = await pickSessions(boot.userId);
  const big = picked.filter(({ rows }) => rows >= 1000);
  const counted = big.filter(({ counted: done }) => done).slice(0, 3);
  const uncounted = big.filter(({ counted: done }) => !done).slice(0, 3);
  console.log(
    `sessions picked: counted ${counted.map(({ id, rows }) => `${id.slice(0, 8)}(${rows} rows)`).join(', ')}; uncounted ${uncounted.map(({ id, rows }) => `${id.slice(0, 8)}(${rows} rows)`).join(', ')}`,
  );
  console.log(
    `\n== steady state, each request alone (first call dropped), ${reps} reps\n${HEADER}`,
  );
  const alone = async (path: string): Promise<void> => {
    await fetchPath(boot, path);
    const measures: Array<Measured> = [];
    for (let rep = 0; rep < reps; rep += 1) {
      measures.push(await measureOne(async () => fetchPath(boot, path)));
    }
    console.log(line(path, measures));
  };
  for (const path of ['/agents', '/sessions', '/sessions?topLevel=true']) await alone(path);
  if (projectId !== undefined) await alone(`/projects/${String(projectId as number)}/pulls`);
  for (const { id } of counted) {
    await alone(`/sessions/${id}/messages?limit=1000`);
    await alone(`/sessions/${id}/messages?limit=1000&after=1000`);
    await alone(`/sessions/${id}/tree`);
  }
  console.log(
    `\n== first open of a session whose rows are not counted yet (one-time recount), then the same page again\n${HEADER}`,
  );
  for (const { id, rows } of uncounted) {
    const first = await measureOne(async () =>
      fetchPath(boot, `/sessions/${id}/messages?limit=1000`),
    );
    const second = await measureOne(async () =>
      fetchPath(boot, `/sessions/${id}/messages?limit=1000`),
    );
    console.log(line(`first open ${id.slice(0, 8)} (${rows} rows)`, [first]));
    console.log(line(`second open ${id.slice(0, 8)}`, [second]));
  }
  const largest = await rowsOf(
    `SELECT "sessionId" AS id, count(*)::int AS rows FROM "sessionMessages" GROUP BY 1 ORDER BY 2 DESC LIMIT 3`,
  );
  console.log(`\n== now-counted sessions and the three largest, each request alone, ${reps} reps\n${HEADER}`);
  const everyone = [
    ...uncounted.map(({ id, rows }) => ({ id, rows })),
    ...largest.map((row) => ({ id: String(row['id']), rows: Number(row['rows']) })),
  ];
  for (const { id, rows } of everyone) {
    const label = `${id.slice(0, 8)} (${rows} rows)`;
    const first = await measureOne(async () =>
      fetchPath(boot, `/sessions/${id}/messages?limit=1000`),
    );
    console.log(line(`messages first call ${label}`, [first]));
    await alone(`/sessions/${id}/messages?limit=1000`);
    await alone(`/sessions/${id}/messages?limit=1000&after=1000`);
    await alone(`/sessions/${id}/tree`);
  }
  process.exit(0);
};

const runAppend = async (): Promise<void> => {
  instrumentQueries();
  startLagSampler();
  const { sessionStore } = await import('../server/modules/claude/sessionStore');
  const [target] = await rowsOf(`SELECT "id" FROM "sessions" ORDER BY "updatedAt" DESC LIMIT 1`);
  const sessionId = String(target?.['id']);
  const sample = await rowsOf(
    `SELECT "type", "payload" FROM "sessionMessages" WHERE "id" > (SELECT max("id") - 400000 FROM "sessionMessages")
      ORDER BY random() LIMIT 400`,
  );
  const entries = sample.map((row) => ({
    ...(row['payload'] as Record<string, unknown>),
    type: String(row['type']),
    uuid: crypto.randomUUID(),
  }));
  const sizes = entries.map((entry) => JSON.stringify(entry).length);
  console.log(
    `sampled ${entries.length} recent rows: mean ${round(mean(sizes) / 1024)} KiB, p95 ${round(percentile(sizes, 0.95) / 1024)} KiB, max ${round(Math.max(...sizes) / 1024)} KiB`,
  );
  const timed = async (label: string, run: () => Promise<void>, units: number): Promise<void> => {
    const cpuBefore = process.cpuUsage();
    const queryMsBefore = probe.queryMs;
    const started = performance.now();
    await run();
    const cpu = process.cpuUsage(cpuBefore);
    console.log(
      `${label}: ${round((cpu.user + cpu.system) / 1000 / units)} ms CPU, ${round((performance.now() - started) / units)} ms wall, ${round((probe.queryMs - queryMsBefore) / units)} ms sql per unit (${units} units)`,
    );
  };
  await timed(
    'JSON.stringify of a stored entry (one publish to the socket channel, before per-client sends)',
    async () => {
      for (let pass = 0; pass < 20; pass += 1) for (const entry of entries) JSON.stringify(entry);
    },
    entries.length * 20,
  );
  await timed(
    'sessionStore.append, one entry per call (what the SDK does with eager flush)',
    async () => {
      for (const entry of entries) {
        await sessionStore.append(
          { projectKey: 'spike', sessionId },
          [{ ...entry, uuid: crypto.randomUUID() }] as never,
        );
      }
    },
    entries.length,
  );
  process.exit(0);
};

const WORKERS: Record<string, () => Promise<void>> = {
  countWorker: async () => {
    (await import('../server/modules/library/countWorker')).startCountWorker();
  },
  triggerSweep: async () => {
    (await import('../server/modules/board/triggers')).startTriggerSweep();
  },
  scheduleSweep: async () => {
    (await import('../server/modules/scheduler/sweep')).startScheduleSweep();
  },
  noteExpiry: async () => {
    (await import('../server/modules/notes/expiry')).startNoteExpirySweep();
  },
  imageSweep: async () => {
    (await import('../server/modules/images/store')).startImageSweep();
  },
  proofCleanup: async () => {
    (await import('../server/modules/artifacts/proof/cleanup')).startProofCleanup();
  },
  runWatch: async () => {
    const { startRunWatchCollection } = await import('../server/modules/ciRunWatch');
    const { runWatchDeps } = await import('../server/modules/sessions/runWatchDelivery');
    startRunWatchCollection(runWatchDeps);
  },
  detachedSsh: async () => {
    (await import('../server/modules/sessions/sshJobs')).startDetachedCollection();
  },
  resourceSampler: async () => {
    (await import('../server/modules/resourceUsage/sampler')).startResourceSampler();
  },
  verdictSweep: async () => {
    (await import('../server/modules/doorVerdict/sweep')).startVerdictSweep();
  },
};

const BROWSER_PAGE_SECONDS = Number(argumentOf('seconds', '90'));

const runBrowsers = async (): Promise<void> => {
  const boot = await bootApp();
  stubGithub();
  if (process.argv.includes('--with-workers')) {
    for (const [name, start] of Object.entries(WORKERS)) {
      if (name !== 'resourceSampler') await start();
    }
    console.log('background workers running beside the browsers (not the resource sampler)');
  }
  const [project] = await rowsOf(
    `SELECT "id" FROM "projects" WHERE "userId" = ${boot.userId} ORDER BY "id" LIMIT 1`,
  );
  const picked = (await pickSessions(boot.userId)).filter(
    ({ rows, counted }) => rows >= 1000 && counted,
  );
  const session = picked[0];
  const pagePaths = [
    ...SHELL_PATHS,
    '/sessions?topLevel=true',
    '/sessions',
    ...(project === undefined ? [] : [`/projects/${String(project['id'])}/pulls`]),
    ...(session === undefined
      ? []
      : [`/sessions/${session.id}/messages?limit=1000`, `/sessions/${session.id}/tree`]),
  ];
  for (const browsers of argumentOf('browsers', '1,2,4').split(',').map(Number)) {
    const walls = new Map<string, Array<number>>();
    const lagBefore = probe.lagSamples.length;
    const cpuBefore = process.cpuUsage();
    const waitBefore = waitingForCoreMs();
    const started = performance.now();
    const stopAt = started + BROWSER_PAGE_SECONDS * 1000;
    await Promise.all(
      Array.from({ length: browsers }, async () => {
        while (performance.now() < stopAt) {
          await Promise.all(
            pagePaths.map(async (path) => {
              const begun = performance.now();
              await fetchPath(boot, path);
              const key = path.replace(/[0-9a-f-]{36}/, ':id');
              walls.set(key, [...(walls.get(key) ?? []), performance.now() - begun]);
            }),
          );
          await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 2000));
        }
      }),
    );
    const elapsedS = (performance.now() - started) / 1000;
    const cpu = process.cpuUsage(cpuBefore);
    console.log(
      `\n== ${browsers} simulated browser(s), each reloading the whole page every 1-3 s for ${BROWSER_PAGE_SECONDS} s: hub process CPU ${round(((cpu.user + cpu.system) / 1e6 / elapsedS) * 100)}% of one core, core wait ${round(((waitingForCoreMs() - waitBefore) / 1000 / elapsedS) * 100)}% of the time, event-loop lag p95 ${round(percentile(probe.lagSamples.slice(lagBefore), 0.95))} ms max ${round(Math.max(0, ...probe.lagSamples.slice(lagBefore)))} ms`,
    );
    console.log('   n  p50ms  p95ms  maxms  path');
    for (const [path, values] of [...walls.entries()].sort(
      (first, second) => mean(second[1]) - mean(first[1]),
    )) {
      console.log(
        `${String(values.length).padStart(4)} ${String(round(percentile(values, 0.5))).padStart(6)} ${String(round(percentile(values, 0.95))).padStart(6)} ${String(round(Math.max(...values))).padStart(6)}  ${path}`,
      );
    }
  }
  process.exit(0);
};

const runWorker = async (): Promise<void> => {
  const name = argumentOf('name', '');
  const seconds = Number(argumentOf('seconds', '45'));
  const start = WORKERS[name];
  instrumentQueries();
  startLagSampler();
  if (start !== undefined) await start();
  const windowStart = performance.now();
  const cpuStart = process.cpuUsage();
  const queriesStart = probe.queries;
  const queryMsStart = probe.queryMs;
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const cpuFirst = process.cpuUsage(cpuStart);
  const queriesFirst = probe.queries - queriesStart;
  const cpuSteadyStart = process.cpuUsage();
  const queriesSteadyStart = probe.queries;
  const queryMsSteadyStart = probe.queryMs;
  await new Promise((resolve) => setTimeout(resolve, (seconds - 5) * 1000));
  const cpuSteady = process.cpuUsage(cpuSteadyStart);
  const steadyS = seconds - 5;
  console.log(
    `${name.padEnd(16)} first 5 s: ${round((cpuFirst.user + cpuFirst.system) / 1000)} ms CPU, ${queriesFirst} sql | then ${steadyS} s: ${round(((cpuSteady.user + cpuSteady.system) / 1000 / steadyS) * 60)} ms CPU/min, ${round(((probe.queries - queriesSteadyStart) / steadyS) * 60)} sql/min, ${round(((probe.queryMs - queryMsSteadyStart) / steadyS) * 60)} sqlMs/min | lag max ${round(Math.max(0, ...probe.lagSamples))} ms | window ${round((performance.now() - windowStart) / 1000)} s | total sqlMs ${round(probe.queryMs - queryMsStart)}`,
  );
  process.exit(0);
};

const runRates = async (): Promise<void> => {
  const show = async (title: string, sql: string): Promise<void> => {
    console.log(`\n== ${title}`);
    for (const row of await rowsOf(sql)) console.log(JSON.stringify(row));
  };
  await show(
    'transcript rows stored per minute, last 24 h by hour (rows/min avg, busiest minute)',
    `SELECT hour, round(sum(n)/60.0, 1) AS "rowsPerMin", max(n) AS "busiestMinute" FROM (
       SELECT date_trunc('hour', "createdAt") AS hour, date_trunc('minute', "createdAt") AS minute, count(*) AS n
         FROM "sessionMessages" WHERE "createdAt" > now() - interval '24 hours' GROUP BY 1, 2) t
     GROUP BY hour ORDER BY hour`,
  );
  await show(
    'runs started per hour (each run start and end flips an agent row pushed to every open client), last 24 h',
    `SELECT date_trunc('hour', "startedAt") AS hour, count(*) AS "runsStarted",
            count("endedAt") AS "runsEndedInHourOfStart"
       FROM "runs" WHERE "startedAt" > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`,
  );
  await show(
    'sessions per user, projects, agents, and table sizes',
    `SELECT (SELECT count(*) FROM "sessions") AS sessions,
            (SELECT count(*) FROM "sessions" WHERE "parentSessionId" IS NULL) AS "topLevelSessions",
            (SELECT count(*) FROM "agents") AS agents,
            (SELECT count(*) FROM "projects") AS projects,
            (SELECT count(*) FROM "sessionMessages") AS "messageRows",
            (SELECT count(*) FROM "sessionMessages" WHERE "entryCountVersion" IS NULL) AS "uncountedRows",
            (SELECT count(DISTINCT "sessionId") FROM "sessionMessages" WHERE "entryCountVersion" IS NULL) AS "sessionsWithUncountedRows"`,
  ).catch((error: unknown) => {
    console.log('table sizes failed', error);
  });
  await show(
    'machine CPU history the hub keeps itself (resourceSamples, scope = machine), last 3 h, per 10 minutes',
    `SELECT date_trunc('hour', "minute") + (extract(minute from "minute")::int / 10) * interval '10 minutes' AS slot,
            round(avg("cpuCores")::numeric, 2) AS "avgCores", max("capacityCores") AS "capacityCores"
       FROM "resourceSamples" WHERE "scope" = 'machine' AND "minute" > now() - interval '3 hours'
      GROUP BY 1 ORDER BY 1`,
  ).catch((error: unknown) => {
    console.log('resourceSamples query failed', error);
  });
  process.exit(0);
};

const phase = argumentOf('phase', 'endpoints');
if (phase === 'endpoints') await runEndpoints();
else if (phase === 'browsers') await runBrowsers();
else if (phase === 'worker') await runWorker();
else if (phase === 'rates') await runRates();
else if (phase === 'append') await runAppend();
else {
  console.error(`unknown phase ${phase}`);
  process.exit(1);
}
