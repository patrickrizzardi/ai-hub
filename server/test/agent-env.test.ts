import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { SessionEvent } from '../../shared/validation/SessionEvent';
import { RESERVED_ENV_NAMES, RESERVED_ENV_PREFIXES } from '../../shared/validation/Secret';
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
 */

let h: Harness;
let run: typeof startTurn;
let standIn = '';

// the module's own, taken before the mock replaces the binding
const realStartup = sdk.startup;

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (args: Parameters<typeof sdk.startup>[0]) =>
      realStartup({ ...args, options: { ...args?.options, pathToClaudeCodeExecutable: standIn } }),
  }));
  h = await startHarness();
  standIn = join(h.outsideRoot, 'claude-stand-in');
  await writeFile(
    standIn,
    '#!/bin/sh\nenv -0 > "$(pwd)/.agent-env"\ncat <&3 > "$(pwd)/.agent-token"\n',
  );
  await chmod(standIn, 0o755);
  ({ startTurn: run } = await import('../modules/claude/execute'));
});

afterAll(async () => {
  await h.stop();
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
  'HUB_PLANTED',
  'LD_PRELOAD',
  'BUN_PLANTED',
  'NODE_OPTIONS',
  'LC_ALL',
  'MALLOC_ARENA_MAX',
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
  const { repoGit } = await import('../modules/git/repoGit');
  const { newWorktreePath, repoPath } = await import('../modules/worktrees/paths');
  const worktreeOf = async (id: number): Promise<string> => {
    const path = newWorktreePath();
    await repoGit.addWorktree(repoPath(id), path, `env/${crypto.randomUUID()}`, 'refs/heads/main');
    places.set(path, repoPath(id));
    return path;
  };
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
  // from.
  test("a session in a project gets that project's secrets, and its token only on the descriptor", async () => {
    // the planted rows cover the exact list and every prefix
    expect(PLANTED.filter((name) => RESERVED_ENV_NAMES.includes(name))).toHaveLength(1);
    expect(
      RESERVED_ENV_PREFIXES.filter((prefix) => !PLANTED.some((name) => name.startsWith(prefix))),
    ).toEqual([]);
    await turnIn(world.parent, world.storefront);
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

describe('what goes wrong at the start of a turn', () => {
  // High tier (secrets). Bug caught: a project secret that will not open (sealed with a key this
  // hub no longer holds, or damaged) failing every turn of the project as "The run failed", with
  // nothing to say which secret or what to do.
  test('a project secret that will not open refuses the turn by name', async () => {
    const { default: Secret } = await import('../database/models/Secret');
    const { default: Session } = await import('../database/models/Session');
    const { createSecret } = await import('../modules/secrets/store');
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
