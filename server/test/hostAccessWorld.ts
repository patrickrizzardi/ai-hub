import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { freePort, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The world every host-access contract test (R1–R12) runs in: the real app and database with the
 * agent runner replaced by a stub (as in hub-tools.test.ts), the hub tools called through the
 * handler a run was given, and the host-access tables read and seeded with SQL. Written from the
 * plan's contracts (cards #335 transport, #336 grant, #337 audit, #340 admin session, #341 admin
 * tools), not from the code: the tables and columns below are the contract's.
 *
 * The transport is configured by env, read on every call (HOST_TRANSPORT, HOST_SSH_*,
 * HOST_SSH_*_KEY_FILE). By default the world points it at a closed port, so a granted call that
 * reaches the transport ends `unreachable` and needs no sshd: what the tests read is whether a
 * refusal happened before any command (no audit row) or after the row was written. The tests that
 * need the compose sshd (a refused transport, an admin open that must succeed) take its address
 * from the environment the suite started in (`baseline`), captured before this file changes it.
 */

export const HOST_OBSERVE = 'mcp__hub__host_observe';
export const HOST_ADMIN_RUN = 'mcp__hub__host_admin_run';
export const HOST_ADMIN_STATUS = 'mcp__hub__host_admin_status';
export const HOST_ADMIN_END = 'mcp__hub__host_admin_end';
export const HOST_TOOLS = [HOST_OBSERVE, HOST_ADMIN_RUN, HOST_ADMIN_STATUS, HOST_ADMIN_END];

// A valid input for each host tool, so a refusal is the grant's or the session's, never the schema's.
export const VALID_HOST_INPUT: Record<string, Record<string, unknown>> = {
  [HOST_OBSERVE]: { probe: 'ports' },
  [HOST_ADMIN_RUN]: { command: 'true', reason: 'contract test' },
  [HOST_ADMIN_STATUS]: {},
  [HOST_ADMIN_END]: {},
};

const HOST_ENV_NAMES = [
  'HOST_TRANSPORT',
  'HOST_SSH_HOST',
  'HOST_SSH_PORT',
  'HOST_SSH_OBSERVE_USER',
  'HOST_SSH_ADMIN_USER',
  'HOST_SSH_HOST_KEY',
  'HOST_SSH_OBSERVE_KEY_FILE',
  'HOST_SSH_ADMIN_KEY_FILE',
  'HOST_ADMIN_ALLOW_NO_LOGIN',
  'HUB_ADMIN_USER_ID',
] as const;

type HostEnvName = (typeof HOST_ENV_NAMES)[number];

// What the suite started with: the compose sshd's address and keys when the stack provides them.
const baseline: Record<HostEnvName, string | undefined> = Object.fromEntries(
  HOST_ENV_NAMES.map((name) => [name, Bun.env[name]]),
) as Record<HostEnvName, string | undefined>;

// A well-formed host key line that matches no real server.
export const WRONG_HOST_KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dkJ3BWOPb';

type RunResult = Awaited<ReturnType<typeof startTurn>['done']>;

export interface HostRun {
  sessionId: string;
  options: RunOptions;
  cancel: () => void;
}

export interface Owner {
  user: number;
  project: number;
}

// What a host tool call came to: `present` is whether the run was given the tool at all.
export interface HostCallOutcome {
  present: boolean;
  // absent, or answered as an error
  refused: boolean;
  text: string;
}

export interface CommandRow {
  id: number;
  level: string;
  status: string;
  sessionId: string | null;
  adminSessionId: number | null;
  finishedAt: Date | null;
}

export interface AdminSessionRow {
  id: number;
  userId: number;
  sessionId: string;
  status: string;
  openedAt: Date;
  expiresAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
}

export interface AdminSessionSeed {
  userId: number;
  sessionId: string;
  status: 'awaitingLogin' | 'open' | 'ended';
  openedAt?: Date;
  expiresAt?: Date | null;
}

export interface HostWorld {
  hub: Harness;
  // sets (a string) or removes (undefined) a host env var; every one is restored by stop
  setEnv: (name: HostEnvName, value: string | undefined) => void;
  // the transport pointed at a closed port, with real-looking config and key files
  resetHostEnv: () => void;
  // the transport pointed at the compose sshd, from the env the suite started in
  useComposeSshd: () => void;
  // a path to a private key file of this world (mode 0600)
  keyFile: string;
  // a user, with an account and a project; the hub admin when `isHubAdmin`
  newOwner: (isHubAdmin: boolean) => Promise<Owner>;
  // an agent of the owner whose tool list is exactly `tools`, host tools included, written without
  // the agent save's schema so a list the save would refuse can be stood in for
  newHostAgent: (owner: Owner, name: string, tools: Array<string>) => Promise<number>;
  // starts a session of the agent and returns its run, whose hub tools can then be called
  startSession: (owner: Owner, agentId: number) => Promise<HostRun>;
  // calls a hub tool of the run as its CLI would
  call: (run: HostRun, tool: string, input: Record<string, unknown>) => Promise<HostCallOutcome>;
  commands: (userId: number) => Promise<Array<CommandRow>>;
  adminSessions: (userId: number) => Promise<Array<AdminSessionRow>>;
  adminSession: (id: number) => Promise<AdminSessionRow | undefined>;
  seedAdminSession: (seed: AdminSessionSeed) => Promise<number>;
  // runs one statement with bound parameters, for a row a test writes around the app
  execute: (statement: string, replacements: Record<string, unknown>) => Promise<void>;
  // empties both host tables, for the next test (at most one session is open across the hub)
  clearHostRows: () => Promise<void>;
  stop: () => Promise<void>;
}

const FIRST_PROMPT = 'host access contract test';

export const startHostWorld = async (): Promise<HostWorld> => {
  const runs: Array<HostRun> = [];
  const stubRunner: typeof startTurn = (_prompt, session, options, { emit, openingId }) => {
    if (openingId !== undefined) {
      emit({ type: 'messageDelivered', id: openingId, sessionId: session.id });
    }
    const ended = Promise.withResolvers<boolean>();
    runs.push({ sessionId: session.id, options, cancel: () => ended.resolve(true) });
    const done = (async (): Promise<RunResult> => {
      const cancelled = await ended.promise;
      emit({
        type: 'turnEnd',
        resultUuid: crypto.randomUUID(),
        isError: false,
        cancelled,
        terminalReason: cancelled ? 'aborted_tools' : null,
        undelivered: [],
        durationMs: 0,
        inputTokens: 0,
        outputTokens: 0,
        sessionId: session.id,
      });
      return {
        blocks: [],
        resultUuid: crypto.randomUUID(),
        isError: false,
        failure: null,
        cancelled,
        terminalReason: cancelled ? 'aborted_tools' : null,
        turnUsd: 0,
        totalUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
    return { send: () => null, cancel: () => ended.resolve(true), done };
  };

  const hub = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  const { sequelize } = await import('../database/models');

  const keyDirectory = await mkdtemp(join(tmpdir(), 'host-access-keys-'));
  const keyFile = join(keyDirectory, 'id_ed25519');
  const { privateKey } = generateKeyPairSync('ed25519');
  await writeFile(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  await chmod(keyFile, 0o600);
  const closedPort = await freePort();

  const setEnv: HostWorld['setEnv'] = (name, value) => {
    Reflect.deleteProperty(Bun.env, name);
    if (value !== undefined) Bun.env[name] = value;
  };

  const resetHostEnv: HostWorld['resetHostEnv'] = () => {
    setEnv('HOST_TRANSPORT', 'plainSsh');
    setEnv('HOST_SSH_HOST', '127.0.0.1');
    setEnv('HOST_SSH_PORT', String(closedPort));
    setEnv('HOST_SSH_OBSERVE_USER', 'observe');
    setEnv('HOST_SSH_ADMIN_USER', 'admin');
    setEnv('HOST_SSH_HOST_KEY', WRONG_HOST_KEY);
    setEnv('HOST_SSH_OBSERVE_KEY_FILE', keyFile);
    setEnv('HOST_SSH_ADMIN_KEY_FILE', keyFile);
    // the dev/test compose sets this; R12 removes it
    setEnv('HOST_ADMIN_ALLOW_NO_LOGIN', '1');
    setEnv('HUB_ADMIN_USER_ID', undefined);
  };

  const useComposeSshd: HostWorld['useComposeSshd'] = () => {
    for (const name of HOST_ENV_NAMES) {
      if (name !== 'HOST_ADMIN_ALLOW_NO_LOGIN' && name !== 'HUB_ADMIN_USER_ID') {
        setEnv(name, baseline[name]);
      }
    }
  };

  const newOwner: HostWorld['newOwner'] = async (isHubAdmin) => {
    const user = await hub.newUser();
    await hub.newAccount(user);
    const project = await hub.newProject(user, 'alpha');
    if (isHubAdmin) setEnv('HUB_ADMIN_USER_ID', String(user));
    return { user, project };
  };

  const newHostAgent: HostWorld['newHostAgent'] = async (owner, name, tools) => {
    const agentId = await hub.newAgent(owner.user, {
      name,
      tools: ['Read'],
      projectIds: [owner.project],
    });
    await sequelize.query(
      'UPDATE "agents" SET "tools" = ARRAY[:tools]::text[] WHERE "id" = :agentId',
      {
        replacements: { tools, agentId },
      },
    );
    return agentId;
  };

  const startSession: HostWorld['startSession'] = async (owner, agentId) => {
    const { dispatch, hubAttachOf } = await import('../modules/sessions/dispatch');
    const sessionId = await dispatch({
      userId: owner.user,
      agentId,
      projectId: owner.project,
      text: FIRST_PROMPT,
      attach: hubAttachOf,
    });
    for (;;) {
      const found = runs.find((candidate) => candidate.sessionId === sessionId);
      if (found !== undefined) return found;
      await Bun.sleep(2);
    }
  };

  const call: HostWorld['call'] = async (run, tool, input) => {
    const shortName = tool.replace('mcp__hub__', '');
    const definition = (run.options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === shortName,
    );
    if (definition === undefined) return { present: false, refused: true, text: '' };
    const result = (await definition.handler(input, {
      signal: new AbortController().signal,
    })) as ToolText;
    return {
      present: true,
      refused: result.isError === true,
      text: result.content.map((part) => part.text).join('\n'),
    };
  };

  const commands: HostWorld['commands'] = async (userId) =>
    sequelize.query<CommandRow>(
      `SELECT "id", "level", "status", "sessionId", "adminSessionId", "finishedAt"
         FROM "hostCommands" WHERE "userId" = :userId ORDER BY "id"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );

  const adminSessions: HostWorld['adminSessions'] = async (userId) =>
    sequelize.query<AdminSessionRow>(
      `SELECT "id", "userId", "sessionId", "status", "openedAt", "expiresAt", "endedAt", "endReason"
         FROM "hostAdminSessions" WHERE "userId" = :userId ORDER BY "id"`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );

  const adminSession: HostWorld['adminSession'] = async (id) =>
    (
      await sequelize.query<AdminSessionRow>(
        `SELECT "id", "userId", "sessionId", "status", "openedAt", "expiresAt", "endedAt", "endReason"
           FROM "hostAdminSessions" WHERE "id" = :id`,
        { replacements: { id }, type: QueryTypes.SELECT },
      )
    )[0];

  const seedAdminSession: HostWorld['seedAdminSession'] = async (seed) => {
    const rows = await sequelize.query<{ id: number }>(
      `INSERT INTO "hostAdminSessions"
              ("userId", "sessionId", "status", "loginUrl", "openedAt", "expiresAt")
       VALUES (:userId, :sessionId, :status, :loginUrl, :openedAt, :expiresAt)
       RETURNING "id"`,
      {
        replacements: {
          userId: seed.userId,
          sessionId: seed.sessionId,
          status: seed.status,
          loginUrl: seed.status === 'awaitingLogin' ? 'https://login.test/admin' : null,
          openedAt: seed.openedAt ?? new Date(),
          expiresAt: seed.expiresAt ?? null,
        },
        type: QueryTypes.SELECT,
      },
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('the admin session seed returned no id');
    return id;
  };

  const execute: HostWorld['execute'] = async (statement, replacements) => {
    await sequelize.query(statement, { replacements });
  };

  const clearHostRows: HostWorld['clearHostRows'] = async () => {
    await sequelize.query('DELETE FROM "hostCommands"');
    await sequelize.query('DELETE FROM "hostAdminSessions"');
  };

  const stop: HostWorld['stop'] = async () => {
    for (const run of runs) run.cancel();
    for (const name of HOST_ENV_NAMES) setEnv(name, baseline[name]);
    await rm(keyDirectory, { recursive: true, force: true });
    await hub.stop();
  };

  return {
    hub,
    setEnv,
    resetHostEnv,
    useComposeSshd,
    keyFile,
    newOwner,
    newHostAgent,
    startSession,
    call,
    commands,
    adminSessions,
    adminSession,
    seedAdminSession,
    execute,
    clearHostRows,
    stop,
  };
};

// Whole seconds, so a stored timestamp and its ISO text compare without sub-millisecond doubt.
export const secondsFromNow = (seconds: number): Date =>
  new Date(Math.floor(Date.now() / 1000) * 1000 + seconds * 1000);
