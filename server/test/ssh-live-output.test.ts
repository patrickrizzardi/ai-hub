import { afterAll, beforeAll, expect, test } from 'bun:test';
import * as v from 'valibot';
import { HostCommandPageSchema, HostCommandViewSchema } from '../../shared/validation/HostCommand';
import type { HostCommandOutputChunk } from '../../shared/validation/HostCommand';
import { ServerViewSchema } from '../../shared/validation/Server';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { setEnv } from './envVars';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * Live output of the ssh tool (sessions/hubSsh.ts, hostAccess/liveOutput.ts): a real session, user,
 * database, HTTP layer and connector, logging in to a real sshd (sshdFixtures.ts) that runs a
 * command which writes in pieces a second apart. High tier (secret scrubbing of a stream).
 */

const api = '/api/v1';
const LIMITS: HubToolLimits = { toolTimeoutMs: 30_000, waitMs: 27_000 };

let h: Harness;
let fixtures: SshdFixtures;
let restoreEnv = (): void => undefined;
let made: Awaited<ReturnType<typeof world>>;
let admin = 0;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.newUser();
  restoreEnv = setEnv({ HUB_ADMIN_USER_ID: String(admin), HUB_SELF_ADDRESSES: '' });
});

// its own hook, so the setup (the sshd, a server, its key, a session) has a time of its own
beforeAll(async () => {
  fixtures = await loadSshdFixtures();
  made = await world();
});

afterAll(async () => {
  restoreEnv();
  const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
  await closeAllServerConnections();
  await h.stop();
});

const world = async (): Promise<{
  agent: number;
  serverName: string;
  keyLine: string;
  ssh: (command: string) => Promise<ToolText>;
}> => {
  const agent = await h.newAgent(admin, { name: `agent ${crypto.randomUUID()}` });
  const account = await h.newAccount(admin);
  expect(
    (await h.api(admin, 'PUT', `${api}/agents/${agent}/ssh-access`, { hours: 1, level: 'admin' }))
      .status,
  ).toBe(200);
  const made = await h.api(admin, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: fixtures.target().address,
    port: fixtures.target().port,
    sshUser: fixtures.users.admin,
  });
  expect(made.status).toBe(201);
  const server = v.parse(ServerViewSchema, made.json);
  const privateKey = fixtures.keys.admin;
  expect(
    (await h.api(admin, 'PUT', `${api}/servers/${server.id}/key`, { privateKey })).status,
  ).toBe(200);
  const { default: Server } = await import('../database/models/Server');
  await Server.update(
    {
      hostKey: fixtures.hostKey,
      hostKeyConfirmedAt: new Date(),
    },
    { where: { id: server.id } },
  );
  expect((await h.api(admin, 'PATCH', `${api}/server-settings`, { sshEnabled: true })).status).toBe(
    200,
  );
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: account,
    userId: admin,
    agentId: agent,
    projectId: null,
    noProject: true,
  });
  const ops = opsMadeElsewhere(
    { userId: admin, sessionId, agentId: agent },
    LIMITS,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor(['mcp__hub__ssh'], ops as unknown as HubOps, LIMITS);
  const tool = set.tools.find((candidate) => candidate.name === 'ssh');
  if (tool === undefined) throw new Error('no ssh tool');
  const bodyLine = privateKey
    .trim()
    .split('\n')
    .find((line) => line.length >= 8 && !line.startsWith('-----'));
  if (bodyLine === undefined) throw new Error('the key has no body line');
  return {
    agent,
    serverName: server.name,
    keyLine: bodyLine,
    ssh: async (command) => (await tool.handler({ server: server.name, command }, {})) as ToolText,
  };
};

// Polls until `read` answers something, or fails after a liveness limit.
const untilAnswered = async <Answer>(read: () => Promise<Answer | undefined>): Promise<Answer> => {
  const giveUpAt = Date.now() + 20_000;
  while (Date.now() < giveUpAt) {
    const answer = await read();
    if (answer !== undefined) return answer;
    await Bun.sleep(10);
  }
  throw new Error('the awaited output never arrived');
};

const pushedOutput = async (
  during: () => Promise<void>,
): Promise<Array<HostCommandOutputChunk>> => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  const pushed: Array<HostCommandOutputChunk> = [];
  setRowUpdatePublisher((_user, message: RowUpdatedMessage | { type: string }) => {
    if ('kind' in message && message.kind === 'hostCommandOutput') pushed.push(message.row);
  });
  try {
    await during();
  } finally {
    setRowUpdatePublisher(() => undefined);
  }
  return pushed;
};

const readRunning = async (
  agent: number,
): Promise<{ id: number; status: string; output: string | null }> => {
  const page = v.parse(
    HostCommandPageSchema,
    (await h.api(admin, 'GET', `${api}/host/commands?show=commands`)).json,
  );
  const row = page.commands.find((command) => command.agentId === agent);
  if (row === undefined) throw new Error('the command is not in the log');
  const view = v.parse(
    HostCommandViewSchema,
    (await h.api(admin, 'GET', `${api}/host/commands/${row.id}`)).json,
  );
  return { id: view.id, status: view.status, output: view.output };
};

// High tier (secrets, data shown to the owner). Bugs caught: output that reaches the owner only
// when the command ends; a secret split across two reads that is sent in two halves, each too short
// to match, so a part of it leaks live; pieces out of order or at wrong offsets, which a client
// appending them would show as scrambled text; a running row missing from the log.
test('a running command is in the log and its scrubbed output arrives in order before it ends', async () => {
  const w = made;
  const firstHalf = w.keyLine.slice(0, 20);
  const secondHalf = w.keyLine.slice(20);
  // the secret is written in two pieces a second apart, so the connection reads it as two
  const command = [
    `printf 'one\\n'`,
    'sleep 1',
    `printf 'warning\\n' >&2`,
    'sleep 1',
    `printf 'key: %s' '${firstHalf}'`,
    'sleep 1',
    `printf '%s\\ntwo\\n' '${secondHalf}'`,
  ].join('; ');
  let answer: ToolText | null = null;
  const pushed = await pushedOutput(async () => {
    const running = w.ssh(command);
    // the row is in the log while the command runs, with what it has written so far
    const early = await untilAnswered(async () => {
      const row = await readRunning(w.agent).catch(() => undefined);
      return row?.output?.includes('one\n') === true ? row : undefined;
    });
    expect(early.status).toBe('running');
    const midKey = await untilAnswered(async () => {
      const row = await readRunning(w.agent);
      return row.output?.includes('key: ') === true ? row : undefined;
    });
    expect(midKey.status).toBe('running');
    // the start of a value is held back, never shown in part
    expect(midKey.output).not.toContain(firstHalf);
    answer = await running;
  });
  // pieces in order, each at the length of everything sent before it
  let sent = 0;
  for (const chunk of pushed) {
    expect(chunk.offset).toBe(sent);
    sent += chunk.text.length;
  }
  const live = pushed.map((chunk) => chunk.text).join('');
  expect(live).toContain('one\nwarning\n');
  expect(live).toContain('[secret: ');
  expect(live).not.toContain(firstHalf);
  expect(live).not.toContain(secondHalf);
  expect(live.endsWith('two\n')).toBe(true);
  expect((answer as ToolText | null)?.isError).not.toBe(true);
  // the finished row is the source of truth and the live text is gone
  const done = await readRunning(w.agent);
  expect(done.status).toBe('done');
  expect(done.output).not.toContain(w.keyLine);
  expect(done.output).toContain('--- stderr ---');
});
