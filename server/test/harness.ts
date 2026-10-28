import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'bun:test';
import pg from 'pg';

/*
 * The test target for the HTTP layer: everything a test of an endpoint needs, built once so the
 * next resource reuses it instead of inventing its own.
 *
 * What it starts, per test file:
 *  - a scratch database on the compose Postgres (the one the app uses), migrated with the real
 *    migrations and dropped afterwards, so queries, constraints and transactions are the real ones;
 *  - the real app (transport/app.ts) listening on a random port, so a request goes through the
 *    real HTTP layer, hooks, error mapping and rate-limiter wiring. The rate limiter keeps its
 *    counters in the compose Dragonfly, so that service must be up too;
 *  - a scratch PROJECTS_ROOT, and a fixture directory standing in for github.com;
 *  - two things replaced, both ours and both seams a test cannot reach any other way: the sign-in
 *    stub and the git runner (modules/git/git.ts) the projects module calls (see below).
 *
 * Run it where the compose network is: `docker compose run --rm server bun test <file>`. A file
 * that uses the harness must run in its own module registry, which `bun test --parallel` (the
 * package.json test script) and a run of a single file both give; two harness files in one
 * non-isolated process would share the first file's database connection.
 *
 * The sign-in seam: the real requireUser (hooks/auth.ts) answers with the one user the process was
 * told to act as, so a test with two users cannot be written against it. The harness swaps the whole
 * module for a requireUser that reads the user from an `x-test-user` header; resolveUser returns
 * null, which is what the real one returns with nothing configured. hooks/auth.ts itself is
 * untouched, and production keeps failing closed. This replaces the stand-in for login, which is
 * the thing that will be replaced by real sessions, so no hub behavior goes untested by it.
 *
 * The git seam: the `git` the projects module calls (modules/git/git.ts) is built with no options,
 * so it allows only the https transport (the projects schema admits only github.com addresses).
 * The harness replaces that one export with a Git built from the same createGit but pointed at a
 * local directory: url.<fixtures>.insteadOf rewrites https://github.com/ to it, and file is
 * allowed as a transport. The clone path, argument handling, environment and cleanup under test
 * are production's; only where github.com is, is not.
 */

export const TEST_GITHUB_TOKEN = `ghp_test_${crypto.randomUUID().replaceAll('-', '')}`;

export interface ApiResponse {
  status: number;
  // the parsed JSON body, undefined for an empty one; tests read fields off it directly
  // oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
  json: any;
  text: string;
}

export interface Harness {
  baseUrl: string;
  // PROJECTS_ROOT for this run
  workspaceRoot: string;
  // a scratch directory outside PROJECTS_ROOT, for tests that need a path that is not a workspace
  outsideRoot: string;
  // makes a user row and returns its id
  newUser: () => Promise<number>;
  // a request as that user; a body is sent as JSON
  api: (userId: number, method: string, path: string, body?: unknown) => Promise<ApiResponse>;
  // makes a git repository the fixture github.com serves as https://github.com/<owner>/<repo>
  fixtureRepo: (owner: string, repo: string) => Promise<void>;
  stop: () => Promise<void>;
}

const databaseConfig = (): { host: string; port: number; user: string; password: string } => ({
  host: Bun.env['DATABASE_HOST'] ?? 'postgres',
  port: Number(Bun.env['DATABASE_PORT'] ?? 5432),
  user: Bun.env['DATABASE_USER'] ?? 'admin',
  password: Bun.env['DATABASE_PASSWORD'] ?? 'password',
});

// Runs one statement on the server's maintenance database ("postgres", which every cluster has),
// where CREATE and DROP DATABASE work.
const adminQuery = async (sql: string): Promise<void> => {
  const client = new pg.Client({ ...databaseConfig(), database: 'postgres' });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
};

const freePort = async (): Promise<number> => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new Error('No free port');
  return port;
};

const runGit = async (cwd: string, args: Array<string>): Promise<void> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    env: {
      PATH: Bun.env['PATH'] ?? '',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.com',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.com',
    },
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`);
};

let started = false;

export const startHarness = async (): Promise<Harness> => {
  if (started) {
    throw new Error('The harness was started twice in one module registry; run with --isolate');
  }
  started = true;

  const databaseName = `hub_test_${crypto.randomUUID().replaceAll('-', '')}`;
  const scratch = await mkdtemp(join(tmpdir(), 'hub-test-'));
  const workspaceRoot = join(scratch, 'workspaces');
  const outsideRoot = join(scratch, 'outside');
  const fixtureRoot = join(scratch, 'github');
  await Promise.all([workspaceRoot, outsideRoot, fixtureRoot].map(async (dir) => mkdir(dir)));
  const port = await freePort();

  await adminQuery(`CREATE DATABASE "${databaseName}"`);

  // Before anything imports the models: they read these once, at import.
  Bun.env['DATABASE_NAME'] = databaseName;
  Bun.env['PROJECTS_ROOT'] = workspaceRoot;
  Bun.env['PORT'] = String(port);
  // the limiter is on in the real app; this only keeps a busy test file from tripping it
  Bun.env['RATE_LIMIT_MAX'] = '1000000';
  Bun.env['GITHUB_TOKEN'] = TEST_GITHUB_TOKEN;

  await mock.module('../transport/hooks/auth', () => ({
    resolveUser: (): null => null,
    requireUser: (ctx: {
      request: { headers: Record<string, string | undefined> };
      response: { setStatusCode: (code: 401) => void };
      state: Record<string, unknown>;
    }): { error: string } | undefined => {
      const userId = Number(ctx.request.headers['x-test-user']);
      if (Number.isInteger(userId) && userId > 0) {
        ctx.state['userId'] = userId;
        return undefined;
      }
      ctx.response.setStatusCode(401);
      return { error: 'Not signed in' };
    },
  }));

  const realGit = await import('../modules/git/git');
  await mock.module('../modules/git/git', () => ({
    ...realGit,
    git: realGit.createGit({
      allowProtocol: 'https:file',
      extraConfig: [[`url.file://${fixtureRoot}/.insteadOf`, 'https://github.com/']],
    }),
  }));

  const { sequelize } = await import('../database/models');
  const { migrate } = await import('../database/migrate');
  await migrate();
  const { default: User } = await import('../database/models/User');
  const { createApp } = await import('../transport/app');
  const app = await createApp();
  await app.listen();
  const baseUrl = `http://127.0.0.1:${port}`;

  const newUser = async (): Promise<number> => {
    const id = crypto.randomUUID();
    const user = await User.create({ email: `${id}@test.local`, password: 'unused', name: id });
    return user.id;
  };

  const api: Harness['api'] = async (userId, method, path, body) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'x-test-user': String(userId), 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse is any, and so is json
    return { status: response.status, json: text === '' ? undefined : JSON.parse(text), text };
  };

  const fixtureRepo: Harness['fixtureRepo'] = async (owner, repo) => {
    const directory = join(fixtureRoot, owner, repo);
    await mkdir(directory, { recursive: true });
    await runGit(directory, ['init', '--quiet', '--initial-branch=main']);
    await writeFile(join(directory, 'README.md'), `# ${owner}/${repo}\n`);
    await runGit(directory, ['add', 'README.md']);
    await runGit(directory, ['commit', '--quiet', '-m', 'fixture']);
  };

  const stop: Harness['stop'] = async () => {
    await app.close();
    await sequelize.close();
    await adminQuery(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await rm(scratch, { recursive: true, force: true });
  };

  return { baseUrl, workspaceRoot, outsideRoot, newUser, api, fixtureRepo, stop };
};
