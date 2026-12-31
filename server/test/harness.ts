import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createConnection, Server as NetServer } from 'node:net';
import { dirname, join } from 'node:path';
import { mock } from 'bun:test';
import type { Sequelize } from 'sequelize';
import type { YinzerFlow } from 'yinzerflow';
import * as v from 'valibot';
import type { startTurn } from '../modules/claude/execute';
import type { RulePicker } from '../modules/relevance/picker';
import type { SessionTitleModel } from '../modules/sessions/sessionTitleModel';
import type { GitApprovals } from '../../shared/validation/Project';
import { dropScratchOnThrowawayServer, isScratchName } from './template-database';
import { seedAgentLibrary, seedRole, seedRule, seedRunbook, seedSession } from './seeds';
import type { SessionSeedFields } from './seeds';
import { useTokenCountCli } from './fakeTokenCountCli';
import type { TokenCounters } from './fakeTokenCountCli';
import { replaceModelSeams } from './modelSeams';
import { storingTranscript } from './storingTranscript';
import { listenWithEvidence } from './listenWithEvidence';
import { routeGithubOrigins } from './routeGithubOrigins';
import { standInForSignIn } from './signInStandIn';
import { settleHubWork } from './settleHubWork';
import { stopScratchDatabase } from './scratchDatabaseStop';

/*
 * The test target for the HTTP layer: everything a test of an endpoint needs, built once so the
 * next resource reuses it instead of inventing its own.
 *
 * What it starts, per test file:
 *  - a scratch database on the compose Postgres (the one the app uses), copied from the migrated
 *    template database (template-database.ts), so queries, constraints and
 *    transactions are the real ones. The migrations run once per set of migrations, in the bun test
 *    preload (preload.ts, from bunfig.toml), before any file's hooks start; a file's own setup is a
 *    CREATE DATABASE ... TEMPLATE, a file copy, which is what keeps it inside the suite's 1 second
 *    limit. The preload makes the copy before the file loads and connects the models to it. The database is
 *    already migrated: a test does not run migrate itself;
 *  - the real app (transport/app.ts) listening on a random port, so a request goes through the
 *    real HTTP layer, hooks, error mapping and rate-limiter wiring. The rate limiter keeps its
 *    counters in the compose Dragonfly, so that service must be up too;
 *  - a scratch PROJECTS_ROOT, and a fixture directory standing in for github.com;
 *  - two things replaced, both ours and both seams a test cannot reach any other way: who is
 *    signed in, unless the file asks for the real sign-in, and where the hub's git
 *    (modules/git/repoGit.ts) finds github.com (see below); beyond them, the network boundary only:
 *    the Claude CLI the token meter boots and the addresses of GitHub.
 *
 * Run it where Postgres and Dragonfly are: `bun run test` (run-suite.ts) in a hub sandbox, or
 * `docker compose run --rm server bun run test` in the compose stack; the connection comes from
 * DB_ADMIN_USER, DB_ADMIN_PASSWORD and REDIS_URL (connection-env.ts). `bun run test <file> <file>`
 * runs just those, and `bun test <file>` one file, which loads the same preload. A file that uses
 * the harness must run in its own module registry, which `bun test --parallel` (what `bun run test`
 * runs) and a run of a single file both give; two harness files in one non-isolated process would
 * share the first file's database connection (`bun test --isolate` separates them).
 *
 * The sign-in seam: a real sign-in costs a bcrypt hash per user, so by default hooks/auth.ts is
 * swapped for a requireUser that reads the user from an `x-test-user` header (none refuses, as no
 * session does), so `api` and `connect` act as the user they name, on a session that never expires
 * and that the editor sign-in's liveSessionById finds live (signInStandIn.ts). With `realAuth: true` nothing is swapped and a file sends the
 * real hub_session cookie (auth.test.ts). The app hashes at `bcryptCost` (4 unless given;
 * production's 12 costs about 0.25 s a hash), limits sign-up and sign-in to `authAttemptsPerMinute`
 * (a million unless given), and keeps its rate counters under a key prefix of this file's own, so
 * no two files or runs share a budget.
 *
 * The image registries, in every file that uses the harness (startHarness and startScratchDatabase):
 * a settings update that adds an allowed version looks its tag up on Docker Hub or GitHub's
 * registry (modules/services/imageTags.ts). The suite reaches neither: the checker every update
 * uses has a closed network, so each lookup answers `unverified` at once. A test of the lookup gives
 * its own checker, over a fake registry.
 *
 * The agent seam, optional: with `runner` given, the startTurn every dispatch calls
 * (modules/claude/execute.ts) is that function instead, so a test of the session socket runs no
 * real agent and spends nothing. Everything else in that module is the real one.
 *
 * The picker seam, optional: with `picker` given, the relevance picker every dispatch asks
 * (modules/relevance/haikuPicker.ts, a model call) is that one instead, so a test decides what it
 * picks, how long it takes and whether it fails, and spends nothing. What the hub does with a pick
 * (the timeout, the record, the appended text, the usage row) stays the real code. `titleModel` does
 * the same for the Haiku call that names a session (sessionTitleModel.ts).
 *
 * The token seam, at the SDK boundary: the token meter (modules/claude/tokenMeter.ts) is the real one,
 * and the CLI it boots (the SDK's `startup`) is a stand-in answering getContextUsage the way the
 * real CLI does, from counters (fakeTokenCountCli.ts). The real CLI boots a process per measurement
 * and asks Anthropic's token-count endpoint, which a test cannot reach, and saving an agent or rule
 * starts a measurement in the background. The counters give one token per character (a tool list
 * counts its length, the hub's tools one), or are the `tokenCounts` a test gives. The meter reads
 * the user's default account token like a real one, so a user whose text is measured needs an
 * account (`newAccount`); a user with none gets the meter's own rejection and an unmeasured count.
 *
 * Websockets: WS_ALLOWED_ORIGINS is set to TEST_ORIGIN, and `connect` opens /api/v1/ws as a user
 * with that Origin unless told otherwise; `upgradeStatus` asks for the same upgrade and returns the
 * status it was answered with.
 *
 * startScratchDatabase alone gives a test a migrated scratch database and the real Sequelize
 * connection to it, with no app (the migration chain test, server/migration-tests/chain.migration.ts,
 * does not use it: it applies the migrations itself, on purpose).
 *
 * The GitHub API seam, at the network boundary: the token Test (modules/secrets/github.ts) and the
 * REST client the git tools use (modules/github/client.ts) are the real ones, asking api.github.com;
 * the harness moves every fetch to api.github.com, and to the log storage a job's log redirects to
 * (GITHUB_LOG_STORAGE_ORIGIN), to `githubApi`, a local server a test starts as its fake GitHub
 * (routeGithubOrigins.ts), so the requests the hub sends and how it reads the answers are
 * production's. Without one they go to a closed port, so no test ever reaches GitHub.
 *
 * The git seam: the one part of the hub that is still wrapped. The `repoGit` every hub git runs on
 * (modules/git/repoGit.ts: a project's clone, the worktree tools, the conversion) is built from the
 * same createRepoGit with github.com moved to `gitRemote`, a local git server a test starts (http),
 * or else to the fixture directory (file), where fixtureRepo makes <owner>/<repo>.git; everything
 * else about it, the hardening included, is production's. It stays wrapped because git is spawned
 * with https the only transport it allows and github.com the only remote it builds, and no
 * environment variable or setting reaches either (repoGit.ts), so no network-boundary fake can stand
 * in for github.com without TLS trust for it. WORKTREES_ROOT is a scratch directory of the run
 * (worktreeRoot).
 *
 * The secrets key: SECRETS_ENCRYPTION_KEY is set to TEST_SECRETS_KEY, made fresh for each file, so
 * the store seals and opens with a real key that no other run shares (startScratchDatabase sets it
 * too). `newAccount` gives the account a sealed token (TEST_CLAUDE_TOKEN), since no turn runs on
 * one without, and `newGitToken` saves TEST_GITHUB_TOKEN as the user's GitHub token, which every
 * clone needs. The hub reads neither token from its environment.
 */

export const TEST_GITHUB_TOKEN = `ghp_test_${crypto.randomUUID().replaceAll('-', '')}`;

export const TEST_ORIGIN = 'http://hub.test';

export const TEST_SECRETS_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
  'base64url',
);

export const TEST_CLAUDE_TOKEN = `sk-ant-oat01-test-${crypto.randomUUID()}`;

// Every git approval switch of a project on (every gated action waits for the owner) or off (every
// one runs at once), as the git tool tests set a project; the merge switch is 'always' or 'never'.
export const everyGitApproval = (wait: boolean): GitApprovals => ({
  push: wait,
  prCreate: wait,
  issueCreate: wait,
  merge: wait ? 'always' : 'never',
  worktreeRemove: wait,
  workflowDispatch: wait,
});

// A port nothing listens on, so a fetch to it fails at once.
const CLOSED_URL = 'http://127.0.0.1:9';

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
  // WORKTREES_ROOT for this run
  worktreeRoot: string;
  // a scratch directory outside PROJECTS_ROOT, for tests that need a path that is not a workspace
  outsideRoot: string;
  // the directory standing in for github.com (fixtureRepo makes <owner>/<repo>.git there)
  fixtureRoot: string;
  // makes a user row and returns its id
  newUser: () => Promise<number>;
  // a request as that user; a body is sent as JSON
  api: (userId: number, method: string, path: string, body?: unknown) => Promise<ApiResponse>;
  // makes a git repository the fixture github.com serves as https://github.com/<owner>/<repo>
  fixtureRepo: (owner: string, repo: string) => Promise<void>;
  // makes a Claude account for the user with a sealed token (the first is the default), returns its id
  newAccount: (userId: number) => Promise<number>;
  // saves TEST_GITHUB_TOKEN as the user's GitHub token, which a clone runs on; returns its id
  newGitToken: (userId: number) => Promise<number>;
  // Seeds for a test's world, each one insert: a test whose subject is not the write itself starts
  // from these, since the endpoint behind each costs a dozen queries (a project's also a git init).
  // They skip the endpoint's checks, so a seed must be a valid row.
  // a ready project with an empty workspace directory (no git repository), as a project made before
  // the hub's layout has it (hubCheckout false)
  newProject: (userId: number, name: string) => Promise<number>;
  // a ready project on the hub's layout with no GitHub repository, made the way the endpoint makes
  // one (projects.ts saveProject): its hub repository with one commit on main, and its workspace
  // the hub's checkout of it
  newHubProject: (userId: number, name: string) => Promise<{ id: number; workspacePath: string }>;
  // an agent of the user with these tools, linked to these projects; rules, runbooks and roles
  // only when given (the ids of rows of the same user), so a test of how the library is read
  // starts from the library without writing it through the endpoints
  newAgent: (
    userId: number,
    fields: {
      name: string;
      description?: string;
      tools?: Array<string>;
      projectIds?: Array<number>;
      roleIds?: Array<number>;
      ruleIds?: Array<number>;
      runbookIds?: Array<number>;
      excludedRuleIds?: Array<number>;
    },
  ) => Promise<number>;
  newSession: (userId: number, accountId: number, fields?: SessionSeedFields) => Promise<string>;
  // a role of the user
  newRole: (userId: number, name: string) => Promise<number>;
  // a rule of the user, held by these roles, or of one of the user's projects; its token counts
  // stay unmeasured
  newRule: (
    userId: number,
    fields: {
      name: string;
      description: string;
      content: string;
      trigger: object;
      roleIds?: Array<number>;
      projectId?: number;
    },
  ) => Promise<number>;
  // a runbook of the user, held by these roles, or of one of the user's projects
  newRunbook: (
    userId: number,
    fields: {
      name: string;
      description: string;
      content: string;
      roleIds?: Array<number>;
      projectId?: number;
    },
  ) => Promise<number>;
  // a seat in the user's org chart for the agent
  newSeat: (userId: number, agentId: number, maxRunning?: number | null) => Promise<number>;
  // a line between two seats of the user's chart
  newLine: (
    userId: number,
    fromSeatId: number,
    toSeatId: number,
    kind?: 'delegate' | 'consult' | 'observe',
  ) => Promise<number>;
  // opens the session socket; null is a caller with no user, origin null sends no Origin header
  connect: (userId: number | null, options?: { origin?: string | null }) => SocketClient;
  // the status an upgrade to the session socket is answered with, as connect would ask for it
  upgradeStatus: (userId: number | null, options?: { origin?: string | null }) => Promise<number>;
  stop: () => Promise<void>;
}

// A websocket client that keeps every message it receives, parsed.
export interface SocketClient {
  socket: WebSocket;
  // oxlint-disable-next-line typescript/no-explicit-any -- tests assert on whatever shape came back
  received: Array<any>;
  // resolves once the upgrade succeeded, rejects when it was refused
  opened: Promise<void>;
  send: (message: unknown) => void;
  // the first message (counting those already received) that matches, waiting up to timeoutMs
  // oxlint-disable-next-line typescript/no-explicit-any -- see received
  next: (match: (message: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => Promise<void>;
}

export const openSocket = (url: string, headers: Record<string, string>): SocketClient => {
  // Bun's WebSocket takes request headers as a second argument, which the DOM type does not know
  const Client = WebSocket as unknown as new (
    url: string,
    options: { headers: Record<string, string> },
  ) => WebSocket;
  const socket = new Client(url, { headers });
  const received: SocketClient['received'] = [];
  const waiters = new Set<() => void>();
  socket.addEventListener('message', (event) => {
    // oxlint-disable-next-line typescript/no-unsafe-assignment -- JSON.parse is any
    received.push(JSON.parse(String(event.data)));
    for (const wake of waiters) wake();
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => {
      resolve();
    });
    socket.addEventListener('error', () => {
      reject(new Error('websocket refused'));
    });
  });
  // a refusal is an expected outcome for some tests; they await opened themselves
  opened.catch(() => undefined);
  const next: SocketClient['next'] = async (match, timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      const check = (): boolean => {
        const found: unknown = received.find(match);
        if (found === undefined) return false;
        waiters.delete(wake);
        clearTimeout(timer);
        resolve(found);
        return true;
      };
      const wake = (): void => {
        check();
      };
      const timer = setTimeout(() => {
        waiters.delete(wake);
        reject(new Error(`no matching message; received ${JSON.stringify(received)}`));
      }, timeoutMs);
      if (!check()) waiters.add(wake);
    });
  const close: SocketClient['close'] = async () =>
    new Promise((resolve) => {
      if (socket.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      socket.addEventListener('close', () => {
        resolve();
      });
      socket.close();
    });
  return {
    socket,
    received,
    opened,
    send: (message) => {
      socket.send(JSON.stringify(message));
    },
    next,
    close,
  };
};

// The HTTP status a websocket upgrade to `url` is answered with: 101 when it is accepted, the
// refusal's status otherwise. A WebSocket client reports a refusal without its status.
export const upgradeStatus = async (
  url: string,
  headers: Record<string, string>,
): Promise<number> => {
  const { hostname, port, pathname } = new URL(url);
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const lines = [
    `GET ${pathname} HTTP/1.1`,
    `Host: ${hostname}:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
  ];
  return new Promise((resolve, reject) => {
    let head = '';
    const socket = createConnection({ host: hostname, port: Number(port) }, () => {
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      head += chunk;
      const end = head.indexOf('\r\n');
      if (end === -1) return;
      socket.destroy();
      resolve(Number(head.slice(0, end).split(' ')[1]));
    });
    socket.on('error', reject);
    socket.on('close', () => {
      reject(new Error(`no status line; received ${JSON.stringify(head)}`));
    });
  });
};

export interface HarnessOptions {
  // replaces startTurn for every dispatch
  runner?: typeof startTurn;
  // the counters the stand-in token-count CLI answers with (fakeTokenCountCli.ts); left out, one token per character
  tokenCounts?: TokenCounters;
  // replaces the relevance picker
  picker?: RulePicker;
  titleModel?: SessionTitleModel; // replaces the session namer's Haiku call
  // the address of a fake GitHub API the token Test and the git tools call instead of api.github.com
  githubApi?: string;
  // the address of a local git server (http) the worktree git fetches from and pushes to instead of
  // github.com; left out, the fixture directory
  gitRemote?: string;
  // the real hooks/auth.ts instead of the x-test-user stand-in (see the header)
  realAuth?: boolean;
  bcryptCost?: number;
  authAttemptsPerMinute?: number;
  // the proxy whose X-Forwarded-For names the client (transport/clientAddress.ts); left out, none
  trustedProxyHost?: string;
  trustedConnectorHost?: string;
  signUpOpen?: boolean;
}

export const CONSTRUCTION_ONLY_PORT = 1;

export const listenOnFreePort = async (app: YinzerFlow): Promise<number> => {
  const configuration: unknown = Reflect.get(app, '_configuration');
  if (typeof configuration !== 'object' || configuration === null || !('port' in configuration)) {
    throw new Error(
      "yinzerflow no longer keeps its port in app._configuration.port: update listenOnFreePort (or use the library's own port 0 support)",
    );
  }
  configuration.port = 0;
  await listenWithEvidence(app);
  const server: unknown = Reflect.get(app, '_server');
  if (!(server instanceof NetServer)) {
    throw new Error(
      "yinzerflow no longer keeps its listening net.Server in app._server: update listenOnFreePort (or use the library's own bound-port report)",
    );
  }
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('The listening server reports no TCP port');
  }
  return address.port;
};

export const runGit = async (cwd: string, args: Array<string>): Promise<void> => {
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

// Commits `files` (path -> content) onto `branch` of a bare repository (a project's hub repository)
// through a throwaway worktree, as work landing there would; for tests of what reads that branch.
export const commitToBranch = async (
  repoDir: string,
  branch: string,
  files: Record<string, string>,
): Promise<void> => {
  const work = await mkdtemp(join(tmpdir(), 'commit-'));
  await rm(work, { recursive: true });
  await runGit(repoDir, ['worktree', 'add', '--quiet', work, branch]);
  try {
    await commitFiles(work, files);
  } finally {
    await runGit(repoDir, ['worktree', 'remove', '--force', work]);
  }
};

// Writes `files` (path -> content) into a repository and commits them on its current branch, as a
// test author would; for tests of the hub's own reads of a repository.
export const commitFiles = async (
  directory: string,
  files: Record<string, string>,
): Promise<void> => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  await runGit(directory, ['add', '--', ...Object.keys(files)]);
  await runGit(directory, ['commit', '--quiet', '-m', 'change']);
};

let started = false;

const startOnce = (): void => {
  if (started) {
    throw new Error('The harness was started twice in one module registry; run with --isolate');
  }
  started = true;
};

export interface ScratchDatabase {
  sequelize: Sequelize;
  stop: () => Promise<void>;
}

/*
 * Refuses to go on when the models are connected to any database but a scratch one. The preload
 * (preload.ts) connects them to this file's own before the file loads; they are somewhere else only
 * when it did not run for this file, and the tests would then write their rows to the app's own
 * database.
 */
const assertScratch = (sequelize: Sequelize): void => {
  const connected = sequelize.getDatabaseName();
  if (!isScratchName(connected)) {
    throw new Error(
      `The models are connected to "${connected}", not a scratch database: the preload (server/test/preload.ts) makes one for a test file that imports './harness', and did not for this file`,
    );
  }
};

// The image registries' seam (see the header): a checker whose every request is refused here.
const closeImageRegistries = async (): Promise<void> => {
  const { createTagChecker, useTagCheckerForTests } = await import('../modules/services/imageTags');
  useTagCheckerForTests(
    createTagChecker({
      fetch: async () => Promise.reject(new Error('The suite reaches no image registry')),
    }),
  );
};

export const startScratchDatabase = async (): Promise<ScratchDatabase> => {
  startOnce();
  await closeImageRegistries();
  Bun.env['SECRETS_ENCRYPTION_KEY'] = TEST_SECRETS_KEY;
  const { sequelize } = await import('../database/models');
  assertScratch(sequelize);
  return {
    sequelize,
    stop: async () => stopScratchDatabase(sequelize),
  };
};

// The agent and picker seams the caller asked for, and the token and git seams always (see the header).
const replaceSeams = async (
  options: HarnessOptions,
  fixtureRoot: string,
): Promise<{ restoreFetch: () => void }> => {
  await closeImageRegistries();
  if (options.runner !== undefined) {
    const { runner } = options;
    const realExecute = await import('../modules/claude/execute');
    const startTurn = storingTranscript(runner);
    await mock.module('../modules/claude/execute', () => ({ ...realExecute, startTurn }));
  }

  await replaceModelSeams(options);

  // saving an agent or rule starts the real meter in the background, and each of its measurements
  // boots a CLI process, which costs a second of CPU and reaches no network here
  await useTokenCountCli(options.tokenCounts);

  const restoreFetch = routeGithubOrigins(options.githubApi ?? CLOSED_URL);

  const realRepoGit = await import('../modules/git/repoGit');
  await mock.module('../modules/git/repoGit', () => ({
    ...realRepoGit,
    repoGit: realRepoGit.createRepoGit(
      options.gitRemote === undefined
        ? { remoteBase: `file://${fixtureRoot}`, allowProtocol: 'file' }
        : { remoteBase: options.gitRemote, allowProtocol: 'http' },
    ),
  }));
  return { restoreFetch };
};

// The run's scratch directory and the roots inside it (see the header).
const scratchDirs = async (): Promise<{
  scratch: string;
  workspaceRoot: string;
  outsideRoot: string;
  fixtureRoot: string;
  worktreeRoot: string;
}> => {
  const scratch = await mkdtemp(join(tmpdir(), 'hub-test-'));
  const dirs = {
    workspaceRoot: join(scratch, 'workspaces'),
    outsideRoot: join(scratch, 'outside'),
    fixtureRoot: join(scratch, 'github'),
    worktreeRoot: join(scratch, 'worktrees'),
  };
  await Promise.all(Object.values(dirs).map(async (dir) => mkdir(dir)));
  return { scratch, ...dirs };
};

export const startHarness = async (options: HarnessOptions = {}): Promise<Harness> => {
  startOnce();

  const { scratch, workspaceRoot, outsideRoot, fixtureRoot, worktreeRoot } = await scratchDirs();

  // Before the modules that read these once, at import, load (the models, already loaded by the preload, do not).
  Bun.env['PROJECTS_ROOT'] = workspaceRoot;
  Bun.env['WORKTREES_ROOT'] = worktreeRoot;
  Bun.env['PORT'] = String(CONSTRUCTION_ONLY_PORT);
  // the limiter is on in the real app; this only keeps a busy test file from tripping it
  Bun.env['RATE_LIMIT_MAX'] = '1000000';
  Bun.env['SECRETS_ENCRYPTION_KEY'] = TEST_SECRETS_KEY;
  Bun.env['WS_ALLOWED_ORIGINS'] = TEST_ORIGIN;

  if (options.realAuth !== true) await standInForSignIn();

  const { restoreFetch } = await replaceSeams(options, fixtureRoot);

  const { sequelize } = await import('../database/models');
  assertScratch(sequelize);
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  const { createSecret, insertSecret } = await import('../modules/secrets/store');
  const { createApp } = await import('../transport/app');
  const app = await createApp({
    bcryptCost: options.bcryptCost ?? 4,
    authAttemptsPerMinute: options.authAttemptsPerMinute ?? 1_000_000,
    rateLimitKeyPrefix: `hub:test:${crypto.randomUUID()}:`,
    signUpOpen: options.signUpOpen ?? true,
    trustedConnectorHost: options.trustedConnectorHost ?? '',
    ...(options.trustedProxyHost === undefined
      ? {}
      : { trustedProxyHost: options.trustedProxyHost }),
  });
  const port = await listenOnFreePort(app);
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
    const directory = join(fixtureRoot, owner, `${repo}.git`);
    await mkdir(directory, { recursive: true });
    await runGit(directory, ['init', '--quiet', '--initial-branch=main']);
    await writeFile(join(directory, 'README.md'), `# ${owner}/${repo}\n`);
    await runGit(directory, ['add', 'README.md']);
    await runGit(directory, ['commit', '--quiet', '-m', 'fixture']);
  };

  // The rows createAccount writes for an account with a token (the account, its token sealed as a
  // model secret, the user's first account its default), written with inserts: its lock, events and
  // pushes are the subject of the accounts' own tests, and cost each world about ten queries.
  const newAccount: Harness['newAccount'] = async (userId) =>
    sequelize.transaction(async (transaction) => {
      const name = `Claude ${crypto.randomUUID()}`;
      const [secret, others] = await Promise.all([
        insertSecret(transaction, { userId, kind: 'model', name, value: TEST_CLAUDE_TOKEN }),
        Account.count({ where: { userId }, transaction }),
      ]);
      const account = await Account.create(
        { userId, name, isDefault: others === 0, weeklyReset: new Date(), secretId: secret.id },
        { transaction },
      );
      return account.id;
    });

  const newGitToken: Harness['newGitToken'] = async (userId) =>
    (await createSecret(userId, { kind: 'git', value: TEST_GITHUB_TOKEN })).id;

  const newProject: Harness['newProject'] = async (userId, name) => {
    const { default: Project } = await import('../database/models/Project');
    const { newWorkspacePath } = await import('../modules/projects/workspace');
    const workspacePath = newWorkspacePath();
    await mkdir(workspacePath, { recursive: true });
    const project = await Project.create({ userId, name, githubUrl: null, workspacePath });
    return project.id;
  };

  const newHubProject: Harness['newHubProject'] = async (userId, name) => {
    const { saveProject } = await import('../modules/projects/projects');
    const project = await saveProject(userId, { name });
    return { id: project.id, workspacePath: project.workspacePath ?? '' };
  };

  const newAgent: Harness['newAgent'] = async (
    userId,
    {
      name,
      description,
      tools = [],
      projectIds = [],
      roleIds = [],
      ruleIds = [],
      runbookIds = [],
      excludedRuleIds = [],
    },
  ) => {
    const { default: Agent } = await import('../database/models/Agent');
    const { default: AgentProject } = await import('../database/models/AgentProject');
    const { AgentToolsSchema } = await import('../../shared/validation/Agent');
    const agent = await Agent.create({
      userId,
      name,
      ...(description === undefined ? {} : { description }),
      definition: `You are ${name}.`,
      defaultModel: 'haiku',
      defaultEffort: 'low',
      // stored as the endpoint stores them: one canonical list
      tools: v.parse(AgentToolsSchema, tools),
    });
    if (projectIds.length > 0) {
      await AgentProject.bulkCreate(
        projectIds.map((projectId) => ({ agentId: agent.id, projectId, userId })),
      );
    }
    await seedAgentLibrary(userId, agent.id, { roleIds, ruleIds, runbookIds, excludedRuleIds });
    return agent.id;
  };

  const newSeat: Harness['newSeat'] = async (userId, agentId, maxRunning = null) => {
    const { default: OrgSeat } = await import('../database/models/OrgSeat');
    return (await OrgSeat.create({ userId, agentId, maxRunning })).id;
  };

  const newLine: Harness['newLine'] = async (userId, fromSeatId, toSeatId, kind = 'delegate') => {
    const { default: OrgLine } = await import('../database/models/OrgLine');
    return (await OrgLine.create({ userId, fromSeatId, toSeatId, kind })).id;
  };

  const wsUrl = `ws://127.0.0.1:${port}/api/v1/ws`;
  const socketHeaders = (
    userId: number | null,
    { origin = TEST_ORIGIN }: { origin?: string | null } = {},
  ): Record<string, string> => ({
    ...(userId === null ? {} : { 'x-test-user': String(userId) }),
    ...(origin === null ? {} : { origin }),
  });
  const connect: Harness['connect'] = (userId, socketOptions) =>
    openSocket(wsUrl, socketHeaders(userId, socketOptions));
  const upgradeStatusOf: Harness['upgradeStatus'] = async (userId, socketOptions) =>
    upgradeStatus(wsUrl, socketHeaders(userId, socketOptions));

  const stop: Harness['stop'] = async () => {
    await settleHubWork();
    restoreFetch();
    await app.close();
    await sequelize.close();
    await dropScratchOnThrowawayServer();
    await rm(scratch, { recursive: true, force: true });
  };

  return {
    baseUrl,
    workspaceRoot,
    worktreeRoot,
    outsideRoot,
    fixtureRoot,
    newUser,
    api,
    fixtureRepo,
    newAccount,
    newGitToken,
    newProject,
    newHubProject,
    newAgent,
    newSession: seedSession,
    newRole: seedRole,
    newRule: seedRule,
    newRunbook: seedRunbook,
    newSeat,
    newLine,
    connect,
    upgradeStatus: upgradeStatusOf,
    stop,
  };
};
