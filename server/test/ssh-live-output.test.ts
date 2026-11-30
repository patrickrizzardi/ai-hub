import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import * as v from 'valibot';
import { HostCommandPageSchema, HostCommandViewSchema } from '../../shared/validation/HostCommand';
import type { HostCommandOutputChunk } from '../../shared/validation/HostCommand';
import { ServerViewSchema } from '../../shared/validation/Server';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import type { OutputListener, RunOutput } from '../modules/hostAccess/transport';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { setEnv } from './envVars';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Live output of the ssh tool (sessions/hubSsh.ts, hostAccess/liveOutput.ts): a real session, user,
 * database and HTTP layer, with only the connector's `run`, the network edge the hub does not own,
 * replaced by a command that writes in pieces when the test says so. No real time passes: each step
 * of the command is released by the test. High tier (secret scrubbing of a stream).
 */

const api = '/api/v1';
const LIMITS: HubToolLimits = { toolTimeoutMs: 30_000, waitMs: 27_000 };

let h: Harness;
let restoreEnv = (): void => undefined;
let made: Awaited<ReturnType<typeof world>>;
let admin = 0;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.newUser();
  restoreEnv = setEnv({ HUB_ADMIN_USER_ID: String(admin), HUB_SELF_ADDRESSES: '' });
});

// its own hook, so the setup (a server, its key, a session) has a time of its own
beforeAll(async () => {
  made = await world();
});

afterAll(async () => {
  restoreEnv();
  await h.stop();
});

// A private key of the user's own (an unencrypted PKCS#8 PEM, which the hub accepts): the hub holds
// it as a secret, so every line of it is a value the output is scrubbed of.
const freshPrivateKey = (): string =>
  generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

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
    host: '127.0.0.1',
    port: 22,
    sshUser: 'tester',
  });
  expect(made.status).toBe(201);
  const server = v.parse(ServerViewSchema, made.json);
  const privateKey = freshPrivateKey();
  expect(
    (await h.api(admin, 'PUT', `${api}/servers/${server.id}/key`, { privateKey })).status,
  ).toBe(200);
  const { default: Server } = await import('../database/models/Server');
  await Server.update(
    {
      hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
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

// A promise the test settles from outside: how a step of the fake command waits to be released.
const gate = (): { opened: Promise<void>; open: () => void } => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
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
  const { serverConnector } = await import('../modules/hostAccess/serverConnector');
  const w = made;
  const firstHalf = w.keyLine.slice(0, 20);
  const secondHalf = w.keyLine.slice(20);
  const afterFirst = gate();
  const afterSecond = gate();
  const afterKey = gate();
  const finish = gate();
  const started = gate();
  const seenByTest = gate();
  const spy = spyOn(serverConnector(), 'run').mockImplementation(
    async (_target, _command, options) => {
      const emit: OutputListener = options.onOutput ?? (() => undefined);
      emit('stdout', 'one\n');
      started.open();
      await afterFirst.opened;
      emit('stderr', 'warning\n');
      await afterSecond.opened;
      // the secret split across two reads of one stream
      emit('stdout', `key: ${firstHalf}`);
      seenByTest.open();
      await afterKey.opened;
      emit('stdout', `${secondHalf}\ntwo\n`);
      await finish.opened;
      const value: RunOutput = {
        exitCode: 0,
        stdout: `one\nkey: ${w.keyLine}\ntwo\n`,
        stderr: 'warning\n',
        truncated: false,
      };
      return { ok: true, value };
    },
  );
  try {
    let answer: ToolText | null = null;
    const pushed = await pushedOutput(async () => {
      const running = w.ssh('echo');
      // the row is in the log while the command runs, with what it has written so far
      await started.opened;
      const early = await readRunning(w.agent);
      expect(early.status).toBe('running');
      expect(early.output).toBe('one\n');
      afterFirst.open();
      afterSecond.open();
      await seenByTest.opened;
      const midKey = await readRunning(w.agent);
      expect(midKey.status).toBe('running');
      // the start of a value is held back, never shown in part
      expect(midKey.output).toBe('one\nwarning\nkey: ');
      afterKey.open();
      finish.open();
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
  } finally {
    spy.mockRestore();
  }
});
