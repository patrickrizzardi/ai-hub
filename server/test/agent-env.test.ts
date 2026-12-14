import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { RESERVED_ENV_NAMES, RESERVED_ENV_PREFIXES } from '../../shared/validation/Secret';
import type { SlotGeometry } from '../modules/heavyGate/layout';
import { HEAVY_MIN_RESERVED_CORES, HEAVY_RESERVED_DIVISOR } from '../modules/heavyGate/settings';
import { startHeavySlots, stopHeavySlots } from '../modules/heavyGate/slots';
import { setEnv } from './envVars';
import { createFakeServers } from './fakeServiceServers';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness, TEST_CLAUDE_TOKEN } from './harness';
import type { Harness } from './harness';

/*
 * What reaches a confined agent's process (modules/claude/execute.ts, confine.ts): its project's
 * secrets as environment variables, and its account's token on descriptor 3 and nowhere in its
 * environment. Proven through the real path: the real startTurn builds the environment, the real
 * SDK spawns through the real confinedSpawn hook, and bubblewrap starts the process inside the
 * sandbox. The one thing replaced is the CLI binary the SDK starts (its pathToClaudeCodeExecutable,
 * set by a wrapper around the SDK's own startup): a stand-in shell script that writes its
 * environment and what it reads from descriptor 3 into its working directory (a worktree of the
 * session's project, since a project's shared folder is read-only), then exits, so the
 * turn then fails to start, which is expected here. A shell command the real CLI runs inherits the
 * CLI's environment the same way, through the same sandbox.
 *
 * High tier (secrets, the sandbox's boundary). Three cases, one per way a session gets its
 * project's variables or none; one for a project secret that will not open; and one for the
 * agent's stderr, scrubbed before the tail the log keeps is cut from it.
 *
 * And a project's services (turnAccess.ts turnServices, services/runtimeEnv.ts): the services
 * daemon is the fake Engine API (fakeDaemon.ts), the catalog's servers are faked at the wire
 * (fakeServiceServers.ts), SERVICES_HOST is the hub's loopback, and the database the route leads to
 * is a stand-in HTTP server on the instance's published port there, so the relay's real hop from
 * the sandbox to the services host is what a request crosses.
 */

let h: Harness;
let fake: FakeDaemon;
let run: typeof startTurn;
let standIn = '';
const STAND_IN = [
  '#!/bin/sh',
  'env -0 > "$(pwd)/.agent-env"',
  'cat <&3 > "$(pwd)/.agent-token"',
  '{ command -v bun; hub-heavy -- sh -c \'echo "$HUB_HEAVY_CORES"; nproc\'; } > "$(pwd)/.agent-heavy" 2>&1',
  '',
].join('\n');

// the module's own, taken before the mock replaces the binding
const realStartup = sdk.startup;
const ONE_CORE_SLOTS: SlotGeometry = {
  slotCores: 1,
  reservedDivisor: HEAVY_RESERVED_DIVISOR,
  minReservedCores: HEAVY_MIN_RESERVED_CORES,
};
let restoreEnv = (): void => undefined;
let heavyLayout: ReturnType<typeof startHeavySlots>;

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (args: Parameters<typeof sdk.startup>[0]) =>
      realStartup({ ...args, options: { ...args?.options, pathToClaudeCodeExecutable: standIn } }),
  }));
  heavyLayout = startHeavySlots(
    mkdtempSync(join(tmpdir(), 'heavy-slots-')),
    undefined,
    ONE_CORE_SLOTS,
  );
  fake = await startFakeDaemon();
  restoreEnv = setEnv({ SERVICES_SOCKET: fake.socket, SERVICES_HOST: '127.0.0.1' });
  h = await startHarness();
  const { useServiceCatalog } = await import('../modules/services/services');
  useServiceCatalog(createFakeServers().registry);
  standIn = join(h.outsideRoot, 'claude-stand-in');
  await writeFile(standIn, STAND_IN);
  await chmod(standIn, 0o755);
  ({ startTurn: run } = await import('../modules/claude/execute'));
});

afterAll(async () => {
  const { serviceInstances } = await import('../modules/services/services');
  serviceInstances().close();
  await h.stop();
  await fake.stop();
  stopHeavySlots();
  restoreEnv();
});

const PEM = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END KEY-----\n';

/*
 * Rows written around the API under names the agent's own environment owns, none of which anything
 * downstream sets, so a row that got through would show: one exact reserved name and one name per
 * reserved prefix. (HOME and CLAUDE_CODE_OAUTH_TOKEN are planted too, and checked for the hub's
 * own value and absence.)
 */
const PLANTED: ReadonlyArray<string> = [
  'GLIBC_TUNABLES',
  'CLAUDE_PLANTED',
  'ANTHROPIC_BASE_URL',
  'LD_PRELOAD',
  'BUN_PLANTED',
  'NODE_OPTIONS',
  'LC_ALL',
  'MALLOC_ARENA_MAX',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'CCR_PLANTED',
];

// What the stand-in wrote: its environment as name to value, and the token it read.
const launched = async (cwd: string): Promise<{ env: Map<string, string>; token: string }> => {
  const raw = await readFile(join(cwd, '.agent-env'), 'utf8');
  const env = new Map(
    raw
      .split('\0')
      .filter((line) => line !== '')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  return { env, token: await readFile(join(cwd, '.agent-token'), 'utf8') };
};

const options = (cwd: string, gitDir?: string): RunOptions => ({
  model: 'haiku',
  effort: 'low',
  cwd,
  title: 'env',
  tools: [],
  systemPrompt: '',
  context: [],
  ...(gitDir === undefined ? {} : { gitDir }),
});

// Where each project's session works: a worktree, its repository beside it.
const places = new Map<string, string>();

// A new worktree of a project on the hub's layout, on a branch of its own from main.
const worktreeOf = async (id: number): Promise<string> => {
  const { repoGit } = await import('../modules/git/repoGit');
  const { newWorktreePath, repoPath } = await import('../modules/worktrees/paths');
  const path = newWorktreePath();
  await repoGit.addWorktree(repoPath(id), path, `env/${crypto.randomUUID()}`, 'refs/heads/main');
  places.set(path, repoPath(id));
  return path;
};

const world = {
  user: 0,
  parent: '',
  child: '',
  lone: '',
  storefront: '',
  game: '',
  scratch: '',
};

beforeAll(async () => {
  const { default: Session } = await import('../database/models/Session');
  const { sequelize } = await import('../database/models');
  const { createSecret, insertSecret } = await import('../modules/secrets/store');
  const { makeScratch } = await import('../modules/projects/workspace');
  world.user = await h.newUser();
  const accountId = await h.newAccount(world.user);
  const { id: storefront } = await h.newHubProject(world.user, 'Storefront');
  const { id: game } = await h.newHubProject(world.user, 'Game');
  const secret = async (projectId: number, envName: string, value: string): Promise<void> => {
    await createSecret(world.user, { kind: 'project', projectId, envName, name: envName, value });
  };
  await secret(storefront, 'STAGING_API_KEY', 'sk-staging-0123456789');
  await secret(storefront, 'DEPLOY_KEY', PEM);
  await secret(game, 'GAME_SERVER_TOKEN', 'game-token-abcdefgh');
  // rows written around the API, under names the agent's own environment owns
  await sequelize.transaction(async (transaction) => {
    for (const [envName, value] of [
      ['HOME', '/planted-home'],
      ['CLAUDE_CODE_OAUTH_TOKEN', 'planted-token'],
      ...PLANTED.map((name) => [name, `planted-${name.toLowerCase()}`]),
    ]) {
      await insertSecret(transaction, {
        userId: world.user,
        kind: 'project',
        name: `Planted ${envName}`,
        value: value ?? '',
        projectId: storefront,
        envName: envName ?? '',
      });
    }
  });
  world.storefront = await worktreeOf(storefront);
  world.game = await worktreeOf(game);
  const session = async (fields: {
    projectId: number | null;
    parentSessionId?: string;
  }): Promise<string> => {
    const id = crypto.randomUUID();
    await Session.create({
      id,
      accountId,
      userId: world.user,
      projectId: fields.projectId,
      noProject: fields.projectId === null,
      parentSessionId: fields.parentSessionId ?? null,
    });
    return id;
  };
  world.parent = await session({ projectId: storefront });
  world.child = await session({ projectId: game, parentSessionId: world.parent });
  world.lone = await session({ projectId: null });
  world.scratch = makeScratch(world.lone);
});

// Starts one turn of the session in `cwd` against the stand-in, which ends it before it starts.
const turnIn = async (sessionId: string, cwd: string): Promise<void> => {
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await run('hello', { userId: world.user, id: sessionId }, options(cwd, places.get(cwd)), {
      emit: () => undefined,
    }).done.catch(() => undefined);
  } finally {
    error.mockRestore();
  }
};

describe("what reaches the agent's sandbox", () => {
  // Bug caught: a project's secrets not reaching the sandbox (bwrap clearing the environment, or
  // the SDK not passing `env` on), a multi-line value cut at its first line, a stored row named
  // HOME or CLAUDE_CODE_OAUTH_TOKEN overriding the agent's own, a stored row under a reserved name
  // or prefix (the loader's, the C runtime's, the CLI's) reaching bwrap and the agent, the token in
  // the environment where any shell command reads it, or not on the descriptor the CLI reads it
  // from; and a project with no service attachments still taking the services path (a call to the
  // services daemon, a load of its attachments, a service variable), which would make every launch
  // wait on a daemon that may be down.
  test("a session in a project gets that project's secrets, and its token only on the descriptor", async () => {
    const daemonCalls = fake.calls.length;
    const { default: ServiceAttachment } = await import('../database/models/ServiceAttachment');
    const loads = spyOn(ServiceAttachment, 'findAll');
    // the planted rows cover the exact list and every prefix
    expect(PLANTED.filter((name) => RESERVED_ENV_NAMES.includes(name))).toHaveLength(1);
    expect(
      RESERVED_ENV_PREFIXES.filter((prefix) => !PLANTED.some((name) => name.startsWith(prefix))),
    ).toEqual([]);
    try {
      await turnIn(world.parent, world.storefront);
    } finally {
      loads.mockRestore();
    }
    // the one count says it has none, and nothing of the services module is loaded
    expect(loads).toHaveBeenCalledTimes(0);
    const { env, token } = await launched(world.storefront);
    expect(PLANTED.filter((name) => env.has(name))).toEqual([]);
    expect([env.get('STAGING_API_KEY'), env.get('DEPLOY_KEY')]).toEqual([
      'sk-staging-0123456789',
      PEM,
    ]);
    expect(env.get('HOME')).toBe(process.env['HOME']);
    expect(env.has('CLAUDE_CODE_OAUTH_TOKEN')).toBe(false);
    expect(env.get('CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR')).toBe('3');
    expect(env.has('GAME_SERVER_TOKEN')).toBe(false);
    expect(token).toBe(TEST_CLAUDE_TOKEN);
    expect([fake.calls.length, [...env.keys()].filter((name) => name.startsWith('DB_'))]).toEqual([
      daemonCalls,
      [],
    ]);
  });

  // Bug caught: a launch whose PATH does not put the core-slot shims first, or whose sandbox cannot
  // reach the lease files, so a heavy run starts unpinned and takes cores from every other run.
  test('a launch gets the core-slot gate: a gated run is pinned to a free pair of slots', async () => {
    if (heavyLayout.slots.length < 2) {
      throw new Error(
        `This host has too few CPUs for a pair of one-core slots (${heavyLayout.slots.length} slot made, 2 needed with ${HEAVY_MIN_RESERVED_CORES} CPUs reserved): the gate has nothing to pin to, so this test cannot check it.`,
      );
    }
    await turnIn(world.parent, world.storefront);
    const [bun, cores, available] = (await readFile(join(world.storefront, '.agent-heavy'), 'utf8'))
      .trim()
      .split('\n');
    const pair = heavyLayout.slots.slice(0, 2).flat();
    expect(bun).toBe(join(process.env['HOME'] ?? '', '.hub-bin', 'bun'));
    expect(cores).toBe(pair.join(','));
    expect(available).toBe(String(pair.length));
  });

  // Bug caught: a dispatched child given its parent's project's secrets instead of its own
  // project's (a game server's token leaking into the storefront's agent, or the other way).
  test("a dispatched child gets its own project's secrets, not its parent's", async () => {
    await turnIn(world.child, world.game);
    const { env } = await launched(world.game);
    expect([env.get('GAME_SERVER_TOKEN'), env.has('STAGING_API_KEY')]).toEqual([
      'game-token-abcdefgh',
      false,
    ]);
  });

  // Bug caught: a session with no project handed some project's secrets.
  test('a session with no project gets none', async () => {
    await turnIn(world.lone, world.scratch);
    const { env, token } = await launched(world.scratch);
    expect(
      ['STAGING_API_KEY', 'DEPLOY_KEY', 'GAME_SERVER_TOKEN'].filter((name) => env.has(name)),
    ).toEqual([]);
    expect(token).toBe(TEST_CLAUDE_TOKEN);
  });
});

describe("the agent's Bash time limit", () => {
  // Medium tier (a feature). Bug caught: the CLI's own 2-minute Bash default and 10-minute cap
  // left in force (the setting not reaching the CLI's environment), so a foreground wait the prompt
  // tells the agent to run is killed long before the hub's waitTimeoutSeconds, or a change to the
  // setting not applying from the next run.
  test("carries both of the CLI's Bash limits from the waitTimeoutSeconds in force", async () => {
    const { updateHubSettings } = await import('../modules/settings/hubSettings');
    const limits = async (): Promise<Array<string | undefined>> => {
      await turnIn(world.lone, world.scratch);
      const { env } = await launched(world.scratch);
      return [env.get('BASH_DEFAULT_TIMEOUT_MS'), env.get('BASH_MAX_TIMEOUT_MS')];
    };
    try {
      await updateHubSettings({ waitTimeoutSeconds: 90 });
      expect(await limits()).toEqual(['90000', '90000']);
      await updateHubSettings({ waitTimeoutSeconds: 600 });
      expect(await limits()).toEqual(['600000', '600000']);
    } finally {
      await updateHubSettings({ waitTimeoutSeconds: null });
    }
  });
});

describe('what goes wrong at the start of a turn', () => {
  // High tier (secrets). Bug caught: a project secret that will not open (sealed with a key this
  // hub no longer holds, or damaged) failing every turn of the project as "The run failed", with
  // nothing to say which secret or what to do.
  test('a project secret that will not open refuses the turn by name', async () => {
    const { default: Secret } = await import('../database/models/Secret');
    const { default: Session } = await import('../database/models/Session');
    const { createSecret, deleteSecret } = await import('../modules/secrets/store');
    const { default: Project } = await import('../database/models/Project');
    const broken = await h.newProject(world.user, 'Broken');
    const secret = await createSecret(world.user, {
      kind: 'project',
      projectId: broken,
      envName: 'BROKEN_KEY',
      name: 'Broken key',
      value: 'broken-value-0123',
    });
    await Secret.update({ nonce: Buffer.alloc(12) }, { where: { id: secret.id } });
    const id = crypto.randomUUID();
    const { accountId } = (await Session.findByPk(world.parent)) ?? { accountId: 0 };
    await Session.create({ id, accountId, userId: world.user, projectId: broken });
    const cwd = (await Project.findByPk(broken))?.workspacePath ?? '';
    const events: Array<SessionEvent> = [];
    const error = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await run(
        'hello',
        { userId: world.user, id },
        { ...options(cwd), readOnlyProject: true },
        {
          emit: (event) => events.push(event),
        },
      ).done.catch(() => undefined);
    } finally {
      error.mockRestore();
      await deleteSecret(world.user, secret.id);
    }
    expect(events.filter((event) => event.type === 'error')).toEqual([
      {
        type: 'error',
        sessionId: id,
        message:
          "The project secret BROKEN_KEY (\"Broken key\") can't be read with the hub's key. Enter its value again in the project's secrets, or delete it, then send the message again.",
      },
    ]);
  });
});

describe("the agent's stderr in the log", () => {
  // High tier (secrets). Bug caught: the stderr tail cut to its last 4,096 characters before it is
  // scrubbed, so a value the cut splits no longer matches and its visible end reaches the log.
  test('is scrubbed before the tail is cut from it', async () => {
    const { confinedSpawn } = await import('../modules/claude/confine');
    const { createRedactor } = await import('../modules/secrets/redact');
    const { makeScratch } = await import('../modules/projects/workspace');
    const value = 'sk-stderr-0123456789abcdef';
    // the value's last ten characters fall inside the kept tail, the rest before it
    const text = `${value}${'z'.repeat(4096 - 10)}`;
    const logged: Array<string> = [];
    const error = spyOn(console, 'error').mockImplementation((...args: Array<unknown>) => {
      logged.push(args.map(String).join(' '));
    });
    try {
      const child = confinedSpawn(makeScratch(crypto.randomUUID()), {
        readOnly: true,
        token: '',
        redactor: createRedactor([{ label: 'STDERR_KEY', value }]),
      })({
        command: '/usr/bin/dash',
        args: ['-c', 'printf "%s" "$STDERR_TEXT" >&2; exit 3'],
        env: { HOME: process.env['HOME'] ?? '/root', STDERR_TEXT: text },
        signal: new AbortController().signal,
      });
      await new Promise<void>((resolve) => {
        (child as unknown as NodeJS.EventEmitter).once('exit', () => {
          resolve();
        });
      });
    } finally {
      error.mockRestore();
    }
    const line = logged.find((entry) => entry.includes('exited with 3')) ?? '';
    expect(line).toContain('z'.repeat(4000));
    expect(line).not.toContain(value.slice(-10));
  });
});

describe("a project's services in the agent's sandbox", () => {
  const shop = { id: 0, cwd: '', session: '', instanceId: 0, holder: '' };
  let database: ReturnType<typeof Bun.serve> | null = null;
  // the lease holders of the instance at each request the stand-in database answered
  const reached: Array<Array<string>> = [];
  let holders: () => Array<string> = () => [];

  beforeAll(async () => {
    const { default: Session } = await import('../database/models/Session');
    const { serviceInstances } = await import('../modules/services/services');
    await h.api(world.user, 'PATCH', '/api/v1/services/postgres', { enabled: true });
    shop.id = (await h.newHubProject(world.user, 'Shop')).id;
    const made = await h.api(
      world.user,
      'POST',
      `/api/v1/projects/${shop.id}/service-attachments`,
      {
        service: 'postgres',
      },
    );
    shop.instanceId = Number(made.json.instance.id);
    await h.api(world.user, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId: shop.id,
      envName: 'SHOP_API_KEY',
      name: 'Shop API key',
      value: 'shop-key-0123456789',
    });
    // a worktree: the project's shared folder is read-only, and the stand-in writes where it runs
    shop.cwd = await worktreeOf(shop.id);
    shop.session = crypto.randomUUID();
    shop.holder = `project:${shop.id}:session:${shop.session}`;
    const { accountId } = (await Session.findByPk(world.parent)) ?? { accountId: 0 };
    await Session.create({ id: shop.session, accountId, userId: world.user, projectId: shop.id });
    holders = () => serviceInstances().leaseHolders(shop.instanceId);
    database = Bun.serve({
      hostname: '127.0.0.1',
      port: Number(made.json.instance.port),
      fetch: () => {
        reached.push(holders());
        return new Response('service answered');
      },
    });
  });

  afterAll(async () => {
    await writeFile(standIn, STAND_IN);
    void database?.stop(true);
  });

  // Runs one turn of the shop's session with `script` as the CLI, and returns what was logged.
  const shopTurn = async (
    script: string,
  ): Promise<{ logged: Array<string>; events: Array<SessionEvent>; failure: unknown }> => {
    await writeFile(standIn, `#!/bin/sh\n${script}\n`);
    const logged: Array<string> = [];
    const events: Array<SessionEvent> = [];
    const error = spyOn(console, 'error').mockImplementation((...args: Array<unknown>) => {
      logged.push(args.map(String).join(' '));
    });
    try {
      const failure = await run(
        'hello',
        { userId: world.user, id: shop.session },
        options(shop.cwd, places.get(shop.cwd)),
        {
          emit: (event) => events.push(event),
        },
      ).done.then(
        () => null,
        (thrown: unknown) => thrown,
      );
      return { logged, events, failure };
    } finally {
      error.mockRestore();
    }
  };

  // High tier (which value wins). Bug caught: a variable a typed secret and a service both define
  // (attaching and saving a secret refuse it, so one here is a bug) given silently to the agent with
  // one of the two values, rather than failing the turn.
  test('a variable both a typed secret and a service define fails the launch', async () => {
    const { accessOf, NO_SERVICES } = await import('../modules/claude/turnAccess');
    const { NO_REDACTION } = await import('../modules/secrets/redact');
    expect(() =>
      accessOf('token', {
        secrets: { DB_HOST: 'typed', KEPT: 'k' },
        services: { ...NO_SERVICES, env: { DB_HOST: '127.0.0.1' } },
        hub: {},
        redactor: NO_REDACTION,
      }),
    ).toThrow('share the names DB_HOST');
  });

  // High tier (the sandbox's boundary, what an agent connects to, a generated password). Bug
  // caught: the variables resolved for a process in the hub (the services host and the published
  // port) instead of the sandbox's 127.0.0.1 port; the variables given without their route, so the
  // port answers nothing; the route reaching more than its instance (the hub's API, a compose
  // service); the lease not held while the agent runs (the idle timer could stop the database under
  // it) or left held once the turn has failed (the instance never idles down); the connection URL,
  // the password alone or DB_PASSWORD's value reaching the hub's log as written.
  test('reaches its database on the sandbox port and nothing else, under a lease the turn ends', async () => {
    const hubPort = new URL(h.baseUrl).port;
    const { logged } = await shopTurn(
      [
        'env -0 > "$(pwd)/.agent-env"; cat <&3 > "$(pwd)/.agent-token"',
        'out="$(pwd)/.agent-net"; : > "$out"',
        'get() { n=$1; shift; r=$(curl -s -m 2 "$@"); printf "%s=%s %s\\n" "$n" "$r" $? >> "$out"; }',
        `get service --noproxy '*' "http://127.0.0.1:$DB_PORT/"`,
        `get hub -o /dev/null -w "%{http_code}" --noproxy '*' http://127.0.0.1:${hubPort}/api/v1/health`,
        'get postgres -o /dev/null -p -w "%{http_connect}" http://postgres:5432/',
        'printf "%s\\n" "$DATABASE_URL" "alone $DB_PASSWORD" "DB_PASSWORD=$DB_PASSWORD" >&2',
        'exit 3',
      ].join('\n'),
    );
    const { env } = await launched(shop.cwd);
    const password = env.get('DB_PASSWORD') ?? '';
    expect(password.length).toBeGreaterThan(16);
    expect([
      env.get('DB_HOST'),
      env.get('DB_PORT'),
      env.get('DATABASE_URL'),
      env.get('SHOP_API_KEY'),
    ]).toEqual([
      '127.0.0.1',
      '5432',
      `postgres://hub_p${shop.id}:${password}@127.0.0.1:5432/shop`,
      'shop-key-0123456789',
    ]);
    expect((await readFile(join(shop.cwd, '.agent-net'), 'utf8')).trim().split('\n')).toEqual([
      'service=service answered 0',
      // 7: nothing listens on the sandbox's own loopback there
      'hub=000 7',
      // 56: the proxy answered the CONNECT 403
      'postgres=403 56',
    ]);
    expect(reached).toEqual([[shop.holder]]);
    expect(holders()).toEqual([]);
    const exit = logged.find((line) => line.includes('exited with 3')) ?? '';
    expect(exit).toContain(
      '[secret: DATABASE_URL]\nalone [secret: DB_PASSWORD]\nDB_PASSWORD=[secret: DB_PASSWORD]',
    );
    expect(logged.join('\n')).not.toContain(password);
  });

  // High tier (the agent never runs without its database). Bug caught: a start that failed letting
  // the agent run anyway against nothing; the turn failing as "The run failed" with no word of the
  // service, its reason or its log lines, or under a kind that does not say it was a service; the
  // log lines cut to the 200 characters other failures get, or the oldest kept and the last line
  // (the one that says why) dropped; the lease left held by the failed turn.
  test('a database that will not start fails the turn with its log lines, before the agent runs', async () => {
    const { serviceInstances } = await import('../modules/services/services');
    const { classifyRunError } = await import('../modules/claude/runError');
    const { rm } = await import('node:fs/promises');
    await serviceInstances().stop(shop.instanceId).done;
    await rm(join(shop.cwd, '.agent-env'), { force: true });
    fake.behaviour.health = 'unhealthy';
    const early = Array.from({ length: 40 }, (_, i) => `LOG:  checkpoint ${i} starting: time`);
    fake.behaviour.logs = [...early, 'FATAL:  could not map shared memory'];
    try {
      const { events, failure } = await shopTurn('env -0 > "$(pwd)/.agent-env"');
      const classified = classifyRunError({ thrown: failure });
      const [head, ...lines] = classified.detail.split('\n');
      expect([classified.kind, head]).toEqual([
        'service',
        'Postgres 18 did not start: Its health check failed, so the agent did not run. Its last log lines:',
      ]);
      // the newest whole lines of the start's tail that fit in 1,000 characters, its last included
      const tail = (failure as { cause: { logLines: Array<string> } }).cause.logLines;
      expect([tail.length, lines]).toEqual([40, tail.slice(-lines.length)]);
      expect([classified.detail.length > 800, classified.detail.length <= 1000]).toEqual([
        true,
        true,
      ]);
      expect(events.filter((event) => event.type === 'error')).toEqual([
        { type: 'error', sessionId: shop.session, message: classified.detail },
      ]);
      expect(await Bun.file(join(shop.cwd, '.agent-env')).exists()).toBe(false);
      expect(holders()).toEqual([]);
    } finally {
      fake.behaviour.health = 'healthy';
      fake.behaviour.logs = [];
    }
  });
});
