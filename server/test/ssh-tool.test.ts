import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { ServerViewSchema } from '../../shared/validation/Server';
import type { HubToolName } from '../../shared/validation/Claude';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { forgetRunScratch, noteRunScratch } from '../modules/claude/runScratch';
import type { RunScratch } from '../modules/claude/runScratch';
import { fingerprintOf } from '../modules/hostAccess/keyFingerprint';
import { setEnv } from './envVars';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { loadSshdFixtures } from './sshdFixtures';
import type { SshdFixtures } from './sshdFixtures';

/*
 * The ssh tool (claude/tools/ssh.ts, sessions/hubSsh.ts, hostAccess/) called through the handler a run
 * is served, bound to a real session, a real database and the real connector against a real sshd
 * (sshdFixtures.ts), with the host-key routes through the real HTTP layer. High tier (authorization,
 * secrets, untrusted input): which calls run nothing (a table, each row a refusal), what an answer
 * and its log row hold, and the wiring that keeps a stale connection from outliving its server.
 * ssh_fetch (claude/tools/sshFetch.ts, sessions/hubSshFetch.ts) is tested in its own describe at the
 * end, over the same worlds, and its pure rules in sessions/hubSshFetch.test.ts. Of the rest, nine
 * tests are over the usual eight for one unit: the refusal table and the connection table run as one
 * test per row, so each row is its own named case.
 */

const api = '/api/v1';
const LIMITS: HubToolLimits = { toolTimeoutMs: 30_000, waitMs: 27_000 };
const TOOLS = [
  'mcp__hub__ssh',
  'mcp__hub__ssh_fetch',
  'mcp__hub__ssh_probe',
] as const satisfies ReadonlyArray<HubToolName>;

let h: Harness;
let fixtures: SshdFixtures;
let restoreEnv = (): void => undefined;
// the hub admin: the only user the address policy lets reach the loopback sshd
let admin = 0;
// a user who is not: the address policy blocks the loopback address for them
let ordinary = 0;
const accounts = new Map<number, number>();

beforeAll(async () => {
  h = await startHarness();
  admin = await h.newUser();
  ordinary = await h.newUser();
  for (const user of [admin, ordinary]) accounts.set(user, await h.newAccount(user));
  restoreEnv = setEnv({ HUB_ADMIN_USER_ID: String(admin), HUB_SELF_ADDRESSES: '' });
});

// its own hook, so the sshd's start has a time of its own
beforeAll(async () => {
  fixtures = await loadSshdFixtures();
});

afterAll(async () => {
  restoreEnv();
  const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
  await closeAllServerConnections();
  await h.stop();
});

interface Called {
  text: string;
  error: boolean;
}

interface World {
  user: number;
  agent: number;
  server: { id: number; name: string };
  sessionId: string;
  call: (input: Record<string, unknown>, signal?: AbortSignal) => Promise<Called>;
  probe: (input: Record<string, unknown>) => Promise<Called>;
  fetch: (input: Record<string, unknown>) => Promise<Called>;
  ops: HubOps;
}

interface Setup {
  // the hub admin, or an ordinary user (the address policy blocks the loopback address for them)
  user?: 'admin' | 'ordinary';
  // what the server is missing, to test its refusal
  key?: boolean;
  // true: pinned and confirmed (the sshd's key); 'other': pinned to a key that is not the sshd's
  hostKey?: boolean | 'other';
  access?: 'base' | 'none';
  // the level of the base grant; admin when left out
  level?: 'observe' | 'admin';
  host?: string;
}

const failureOf = (response: { status: number; json: unknown }): string =>
  `${response.status} ${JSON.stringify(response.json)}`;

// A user's agent with SSH access, a server of theirs, and the tool bound to a new session of it.
const world = async (setup: Setup = {}): Promise<World> => {
  const user = setup.user === 'ordinary' ? ordinary : admin;
  const agent = await h.newAgent(user, { name: `agent ${crypto.randomUUID()}` });
  if (setup.access !== 'none') {
    const granted = await h.api(user, 'PUT', `${api}/agents/${agent}/ssh-access`, {
      hours: 1,
      level: setup.level ?? 'admin',
    });
    expect(granted.status, failureOf(granted)).toBe(200);
  }
  const made = await h.api(user, 'POST', `${api}/servers`, {
    name: `box ${crypto.randomUUID()}`,
    host: setup.host ?? fixtures.target().address,
    port: fixtures.target().port,
    sshUser: fixtures.users.admin,
  });
  expect(made.status, failureOf(made)).toBe(201);
  const server = v.parse(ServerViewSchema, made.json);
  if (setup.key ?? true) {
    const keyed = await h.api(user, 'PUT', `${api}/servers/${server.id}/key`, {
      privateKey: fixtures.keys.admin,
    });
    expect(keyed.status, failureOf(keyed)).toBe(200);
  }
  const pin = setup.hostKey ?? true;
  if (pin !== false) {
    const { default: Server } = await import('../database/models/Server');
    await Server.update(
      {
        hostKey: pin === 'other' ? fixtures.otherHostKey : fixtures.hostKey,
        hostKeyConfirmedAt: new Date(),
      },
      { where: { id: server.id } },
    );
  }
  expect((await h.api(user, 'PATCH', `${api}/server-settings`, { sshEnabled: true })).status).toBe(
    200,
  );

  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: accounts.get(user) ?? 0,
    userId: user,
    agentId: agent,
    projectId: null,
    noProject: true,
  });
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId: agent },
    LIMITS,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, LIMITS);
  const callTool = async (
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Called> => {
    const definition = set.tools.find((candidate) => candidate.name === name);
    if (definition === undefined) throw new Error(`no ${name} tool`);
    const result = (await definition.handler(
      input,
      signal === undefined ? {} : { signal },
    )) as ToolText;
    return {
      text: result.content.map(({ text }) => text).join('\n'),
      error: result.isError === true,
    };
  };
  return {
    user,
    agent,
    server,
    sessionId,
    call: async (input, signal) => callTool('ssh', input, signal),
    probe: async (input) => callTool('ssh_probe', input),
    fetch: async (input) => callTool('ssh_fetch', input),
    ops: ops as unknown as HubOps,
  };
};

interface LoggedRow {
  id: string;
  probe: string | null;
  status: string;
  command: string | null;
  output: string | null;
  exitCode: number | null;
  truncated: boolean;
  serverId: number | null;
  grantId: number | null;
  agentId: number | null;
  sessionId: string | null;
  level: string;
}

// The rows of one agent's calls (each world has an agent of its own; the user's others log too).
const logged = async (agent: number): Promise<Array<LoggedRow>> => {
  const { sequelize } = await import('../database/models');
  return sequelize.query<LoggedRow>(
    `SELECT "id", "probe", "status", "command", "output", "exitCode", "truncated", "serverId", "grantId",
            "agentId", "sessionId", "level"
       FROM "hostCommands" WHERE "agentId" = $1 ORDER BY "id"`,
    { bind: [agent], type: QueryTypes.SELECT },
  );
};

// A path on the SERVER that a command of ours would create: proof the command ran, or that it did
// not. This process never reads or writes it: with the compose sshd-test service the server is
// another container, and its /tmp is not ours (see onServer).
const sentinel = (): string => `/tmp/ssh-tool-${crypto.randomUUID()}`;

// A world of its own whose connection is kept open, used only to look at and change the server's
// files, so a check never rides on the agent a test refuses or revokes.
let control: World;

// its own hook, so the first connection has a time limit of its own
beforeAll(async () => {
  control = await world();
  expect((await control.call({ server: control.server.name, command: 'true' })).error).toBe(false);
});

// Runs a command on the server and returns its answer. Whatever a test needs the server to see, or
// to find not done, goes through this and never through this process's own filesystem: the sshd is
// not always a process of ours that shares our /tmp.
const onServer = async (command: string): Promise<Called> =>
  control.call({ server: control.server.name, command });

const existsOnServer = async (path: string): Promise<boolean> => {
  const answer = await onServer(
    `if [ -e ${path} ]; then echo SERVER-HAS; else echo SERVER-LACKS; fi`,
  );
  expect(answer.error).toBe(false);
  const has = answer.text.includes('SERVER-HAS\n');
  expect(has || answer.text.includes('SERVER-LACKS\n')).toBe(true);
  return has;
};

// The ssh masters the hub holds open for one server: HostKeyAlias is in each one's argv.
const masters = async (user: number, serverId: number): Promise<number> => {
  const alias = `HostKeyAlias=hub-server-${user}-${serverId}`;
  let count = 0;
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    const argv = await readFile(`/proc/${entry}/cmdline`, 'utf8').catch(() => '');
    if (argv.includes(alias) && argv.includes('\0-M\0')) count += 1;
  }
  return count;
};

describe('one command', () => {
  // High tier (the refusals decide whether anything runs). Bug caught, one row each: a call that
  // runs although the agent has no access, its access was revoked or ran out, the user's switch is
  // off, its key is missing, its host key is not confirmed
  // (or was withdrawn after a change), or its address is blocked; an unknown name that does not say
  // which names exist; a refusal that logs a row or shows a non-admin the resolved internal address.
  const refusals: Array<[string, Setup, RegExp, ((w: World) => Promise<void>) | null]> = [
    ['no access was ever granted', { access: 'none' }, /no live SSH access/, null],
    [
      'the access was revoked',
      {},
      /no live SSH access/,
      async (w) => void (await h.api(w.user, 'DELETE', `${api}/agents/${w.agent}/ssh-access`)),
    ],
    [
      'the access ran out',
      {},
      /no live SSH access/,
      async (w) => {
        const { sequelize } = await import('../database/models');
        await sequelize.query(
          `UPDATE "sshAccess" SET "createdAt" = now() - interval '3 hours',
             "expiresAt" = now() - interval '1 hour' WHERE "agentId" = ${w.agent}`,
        );
      },
    ],
    [
      'the user switched SSH off',
      {},
      /SSH is switched off/,
      async (w) =>
        void (await h.api(w.user, 'PATCH', `${api}/server-settings`, { sshEnabled: false })),
    ],
    ['the server has no key', { key: false }, /has no private key/, null],
    ['the host key is not confirmed', { hostKey: false }, /host key .* is not confirmed/, null],
    [
      'the address is blocked',
      { user: 'ordinary', host: 'localhost' },
      /one the hub may not connect to/,
      null,
    ],
  ];

  test.each(refusals)(
    'is refused, running nothing, when %s',
    async (_name, setup, reason, change) => {
      const w = await world(setup);
      if (change !== null) await change(w);
      const touched = sentinel();
      const refused = await w.call({ server: w.server.name, command: `touch ${touched}` });
      // the switch is the user's: put it back for the files' other worlds
      await h.api(w.user, 'PATCH', `${api}/server-settings`, { sshEnabled: true });
      expect(refused.error).toBe(true);
      expect(refused.text).toMatch(reason);
      expect(refused.text).toContain('ran nothing');
      // a non-admin is never shown the address a name resolved to
      expect(refused.text).not.toMatch(/127\.0\.0\.1|::1/);
      expect(await existsOnServer(touched)).toBe(false);
      expect(await logged(w.agent)).toEqual([]);
    },
  );

  test('an unknown server name is refused with the names the user has', async () => {
    const w = await world();
    const refused = await w.call({ server: 'no such box', command: 'true' });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain(`"${w.server.name}"`);
    expect(await logged(w.agent)).toEqual([]);
  });
});

describe('the observe level and its probes', () => {
  // High tier (authorization, untrusted input). Bug caught: the free ssh tool running at observe
  // (the sentinel would exist); a refusal that writes a log row; a refusal that does not say what
  // level the agent has.
  test('ssh is refused at observe, running nothing and logging nothing', async () => {
    const w = await world({ level: 'observe' });
    const touched = sentinel();
    const refused = await w.call({ server: w.server.name, command: `touch ${touched}` });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('observe level');
    expect(refused.text).toContain('ran nothing');
    expect(await existsOnServer(touched)).toBe(false);
    expect(await logged(w.agent)).toEqual([]);
  });

  // High tier (authorization). Bug caught: detached true starting a free command at observe (the
  // sentinel would exist, a detachedPending row would be written and a job collected later), or
  // after the access was revoked: the detached start answers to the same per-call check.
  test.each([
    ['at observe', { level: 'observe' as const }, /observe level/, null],
    [
      'after the access was revoked',
      {},
      /no live SSH access/,
      async (w: World) =>
        void (await h.api(w.user, 'DELETE', `${api}/agents/${w.agent}/ssh-access`)),
    ],
  ])(
    'ssh with detached true is refused %s, running and logging nothing',
    async (_name, setup, reason, edit) => {
      const w = await world(setup);
      if (edit !== null) await edit(w);
      const touched = sentinel();
      const refused = await w.call({
        server: w.server.name,
        command: `touch ${touched}`,
        detached: true,
      });
      expect(refused.error).toBe(true);
      expect(refused.text).toMatch(reason);
      expect(refused.text).toContain('ran nothing');
      expect(await existsOnServer(touched)).toBe(false);
      expect(await logged(w.agent)).toEqual([]);
    },
  );

  // High tier. Bug caught: a probe that does not run on the server, a log row at the wrong level or
  // without the probe's name and the exact line run, or an answer without the exit code and streams.
  test('a probe runs at observe and is logged at level observe with its name', async () => {
    const w = await world({ level: 'observe' });
    const answer = await w.probe({ server: w.server.name, probe: 'disk' });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('Exit code: 0');
    expect(answer.text).toContain('Filesystem');
    expect(await logged(w.agent)).toMatchObject([
      {
        status: 'done',
        level: 'observe',
        probe: 'disk',
        command: "'df' '-h'",
        exitCode: 0,
        serverId: w.server.id,
        agentId: w.agent,
      },
    ]);
  });

  // High tier. Bug caught: an admin agent without the probes; a probe's line count or unit reaching
  // the server unquoted (the log row holds the line that ran).
  test('an admin agent runs a probe too, with its arguments quoted in the log row', async () => {
    const w = await world();
    const answer = await w.probe({
      server: w.server.name,
      probe: 'unit-logs',
      args: { unit: 'no-such-unit-here.service', lines: 3 },
    });
    expect(answer.error).toBe(false);
    expect(await logged(w.agent)).toMatchObject([
      {
        level: 'observe',
        probe: 'unit-logs unit=no-such-unit-here.service lines=3',
        command: "'journalctl' '--no-pager' '-u' 'no-such-unit-here.service' '-n' '3'",
      },
    ]);
  });

  // High tier (untrusted input). Bug caught, one row each: a probe call that runs something other
  // than a registry probe or with an argument that is not valid: it must run nothing and log nothing,
  // and the refusal names the probe or the argument.
  const probeRefusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ['an unknown probe', { probe: 'shell', args: { command: 'id' } }, /no probe named "shell"/],
    ['a probe given as a command line', { probe: 'df -h; id' }, /no probe named/],
    ['an argument the probe does not take', { probe: 'disk', args: { path: '/' } }, /path/],
    [
      'a unit that is shell syntax',
      { probe: 'service-status', args: { unit: 'a; touch SENTINEL' } },
      /unit/,
    ],
    ['a unit that is an option', { probe: 'service-status', args: { unit: '--all' } }, /unit/],
    ['a missing unit', { probe: 'unit-logs', args: { lines: 5 } }, /unit/],
    [
      'a line count over the cap',
      { probe: 'unit-logs', args: { unit: 'a.service', lines: 1001 } },
      /lines/,
    ],
    [
      'a container that is shell syntax',
      { probe: 'container-logs', args: { container: '$(touch SENTINEL)' } },
      /container/,
    ],
  ];

  test.each(probeRefusals)(
    'refuses %s, running and logging nothing',
    async (_name, input, reason) => {
      const w = await world({ level: 'observe' });
      const touched = sentinel();
      const refused = await w.probe({
        server: w.server.name,
        ...JSON.parse(JSON.stringify(input).replaceAll('SENTINEL', touched)),
      });
      expect(refused.error).toBe(true);
      expect(refused.text).toMatch(reason);
      expect(refused.text).toContain('ran nothing');
      expect(await existsOnServer(touched)).toBe(false);
      expect(await logged(w.agent)).toEqual([]);
    },
  );

  // High tier (authorization). Bug caught: a probe served to an agent whose access ended or that
  // never had any, or one that skips the address and host-key checks the ssh tool makes.
  test('a probe is refused without access, and with an unconfirmed host key', async () => {
    const none = await world({ access: 'none' });
    const noAccess = await none.probe({ server: none.server.name, probe: 'disk' });
    expect(noAccess.error).toBe(true);
    expect(noAccess.text).toMatch(/no live SSH access/);
    const unpinned = await world({ level: 'observe', hostKey: false });
    const refused = await unpinned.probe({ server: unpinned.server.name, probe: 'disk' });
    expect(refused.text).toMatch(/host key .* is not confirmed/);
    expect(await logged(none.agent)).toEqual([]);
    expect(await logged(unpinned.agent)).toEqual([]);
  });
});

describe('what a log row and an answer hold', () => {
  // High tier (secrets). Bug caught: a private key printed one line at a time (a pager, a wrapped
  // log, an agent that prints it in pieces) matches no whole-value scrub, so each line reaches the
  // answer and the log row, in the command's output and in the command text itself.
  test('a key printed line by line is scrubbed on every line, in the answer and in the log row', async () => {
    const w = await world();
    const { default: Server } = await import('../database/models/Server');
    const { readServerKey } = await import('../modules/secrets/store');
    const stored = await Server.findByPk(w.server.id);
    const key = await readServerKey(w.user, Number(stored?.keySecretId));
    const lines = key.trim().split('\n');
    const body = lines.filter((line) => line.length >= 8 && !line.startsWith('-----'));
    expect(body.length).toBeGreaterThan(1);
    const printed = await w.call({
      server: w.server.name,
      command: lines.map((line) => `echo '${line}'`).join('; '),
    });
    expect(printed.error).toBe(false);
    for (const line of body) expect(printed.text).not.toContain(line);
    expect(printed.text).toMatch(/\[secret: Server \d+ key\]/);
    const [row] = await logged(w.agent);
    for (const line of body) {
      expect(row?.output).not.toContain(line);
      expect(row?.command).not.toContain(line);
    }
  });

  // High tier. Bug caught: output past the cap held whole (memory and a context flood), a cut that
  // is not reported (truncated false), or a cut command that claims an exit code of its own.
  test('output past 64 KiB is cut, reported as truncated, and has no exit code', async () => {
    const w = await world();
    const cut = await w.call({
      server: w.server.name,
      command: 'head -c 300000 /dev/zero | tr "\\0" a',
    });
    expect(cut.error).toBe(false);
    expect(cut.text).toContain('Truncated: yes');
    expect(cut.text).toContain('Exit code: none');
    expect(cut.text.length).toBeLessThan(80 * 1024);
    const [row] = await logged(w.agent);
    expect(row).toMatchObject({ status: 'done', truncated: true, exitCode: null });
  });
});

describe('the connection and the host key', () => {
  // High tier. Bug caught: a call stopped mid-run (the owner's Stop, the CLI's timeout) whose row
  // stays running; the timeout's own end is the connector's (directSsh.test.ts); a connection to a server whose key changed that is used anyway, or one that keeps
  // using the old pin as if it were confirmed, or that cannot be confirmed again.
  test('a stopped call fails its row; a changed host key is refused, withdrawn, and confirmed again', async () => {
    const w = await world();
    const slow = await w.call(
      { server: w.server.name, command: 'sleep 30' },
      AbortSignal.timeout(300),
    );
    expect(slow.error).toBe(true);
    expect(slow.text).toContain('stopped before the command finished');
    expect((await logged(w.agent)).map(({ status }) => status)).toEqual(['failed']);

    const wrong = await world({ hostKey: 'other' });
    const refused = await wrong.call({ server: wrong.server.name, command: 'true' });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('different host key');
    const after = v.parse(
      ServerViewSchema,
      (await h.api(wrong.user, 'GET', `${api}/servers/${wrong.server.id}`)).json,
    );
    expect(after.hostKey).toBe(fixtures.otherHostKey);
    expect(after.hostKeyConfirmedAt).toBeNull();
    expect(after.hostKeyChangedAt).not.toBeNull();
    // withdrawn: the next call does not connect at all
    const again = await wrong.call({ server: wrong.server.name, command: 'true' });
    expect(again.text).toContain('is not confirmed');

    const fetched = await h.api(
      wrong.user,
      'POST',
      `${api}/servers/${wrong.server.id}/host-key/fetch`,
    );
    const confirmed = await h.api(
      wrong.user,
      'POST',
      `${api}/servers/${wrong.server.id}/host-key/confirm`,
      { fingerprint: fetched.json.fingerprint },
    );
    expect(confirmed.status, failureOf(confirmed)).toBe(200);
    expect(v.parse(ServerViewSchema, confirmed.json)).toMatchObject({
      hostKey: fixtures.hostKey,
      hostKeyChangedAt: null,
    });
    expect((await wrong.call({ server: wrong.server.name, command: 'echo ok' })).text).toContain(
      'ok',
    );
  });

  // High tier (a pin is what the person trusted). Bug caught: a fetch that pins, a confirm that pins
  // a key whose fingerprint the person did not see, or either route answering another user's server
  // or a blocked address.
  test('fetch answers the fingerprint and pins nothing; confirm pins only the fingerprint it was given', async () => {
    const w = await world({ hostKey: false });
    const base = `${api}/servers/${w.server.id}/host-key`;
    const fetched = await h.api(w.user, 'POST', `${base}/fetch`);
    expect(fetched.status, failureOf(fetched)).toBe(200);
    const [type, base64] = fixtures.hostKey.split(' ');
    expect(fetched.json).toEqual({
      fingerprint: fingerprintOf(Buffer.from(base64 ?? '', 'base64')),
      keyType: type,
    });
    const untouched = v.parse(
      ServerViewSchema,
      (await h.api(w.user, 'GET', `${api}/servers/${w.server.id}`)).json,
    );
    expect(untouched).toMatchObject({ hostKey: null, hostKeyConfirmedAt: null });

    const wrong = await h.api(w.user, 'POST', `${base}/confirm`, {
      fingerprint: `SHA256:${'A'.repeat(43)}`,
    });
    expect(wrong.status).toBe(409);
    expect(wrong.json.code).toBe('hostKeyMismatch');
    expect(
      v.parse(ServerViewSchema, (await h.api(w.user, 'GET', `${api}/servers/${w.server.id}`)).json)
        .hostKey,
    ).toBeNull();
    expect((await h.api(w.user, 'POST', `${base}/confirm`, { fingerprint: 'nope' })).status).toBe(
      400,
    );
    const pinned = await h.api(w.user, 'POST', `${base}/confirm`, {
      fingerprint: fetched.json.fingerprint,
    });
    expect(pinned.status, failureOf(pinned)).toBe(200);
    expect(v.parse(ServerViewSchema, pinned.json)).toMatchObject({
      hostKey: fixtures.hostKey,
      hostKeyChangedAt: null,
    });
    expect(v.parse(ServerViewSchema, pinned.json).hostKeyConfirmedAt).not.toBeNull();

    // another user's server answers as one that does not exist; a blocked address is named
    expect((await h.api(ordinary, 'POST', `${base}/fetch`)).status).toBe(404);
    const blocked = await world({ user: 'ordinary' });
    const refused = await h.api(
      ordinary,
      'POST',
      `${api}/servers/${blocked.server.id}/host-key/fetch`,
    );
    expect(refused.status).toBe(400);
    expect(refused.json.code).toBe('blockedAddress');
    expect(JSON.stringify(refused.json)).not.toContain('127.0.0.1');
  });

  // High tier (a stale connection keeps running commands against the old host or with the old key).
  // Bug caught, one row each: a connection that survives an edit of its server's target or key, or its
  // delete; one that is closed by an edit that changes nothing it was made with (a rename).
  const edits: Array<[string, (w: World) => Promise<unknown>, boolean]> = [
    [
      'a rename',
      async (w) => h.api(w.user, 'PATCH', `${api}/servers/${w.server.id}`, { name: 'renamed' }),
      true,
    ],
    [
      'a new port',
      async (w) => h.api(w.user, 'PATCH', `${api}/servers/${w.server.id}`, { port: 2 }),
      false,
    ],
    [
      'a new SSH user',
      async (w) => h.api(w.user, 'PATCH', `${api}/servers/${w.server.id}`, { sshUser: 'someone' }),
      false,
    ],
    [
      'a new host',
      async (w) =>
        h.api(w.user, 'PATCH', `${api}/servers/${w.server.id}`, { host: 'other.example.com' }),
      false,
    ],
    [
      'a new key',
      async (w) =>
        h.api(w.user, 'PUT', `${api}/servers/${w.server.id}/key`, {
          privateKey: fixtures.keys.stranger,
        }),
      false,
    ],
    [
      'the key removed',
      async (w) => h.api(w.user, 'DELETE', `${api}/servers/${w.server.id}/key`),
      false,
    ],
    [
      'the server deleted',
      async (w) => h.api(w.user, 'DELETE', `${api}/servers/${w.server.id}`),
      false,
    ],
  ];

  test.each(edits)(
    "after %s the server's connection is kept only if nothing it was made with changed",
    async (_name, edit, kept) => {
      const w = await world();
      expect((await w.call({ server: w.server.name, command: 'true' })).error).toBe(false);
      expect(await masters(w.user, w.server.id)).toBe(1);
      await edit(w);
      expect(await masters(w.user, w.server.id)).toBe(kept ? 1 : 0);
    },
  );
});

describe('a detached command', () => {
  // The hub messages a session is sent: the session's inbox, as a running session has.
  const inboxOf = async (sessionId: string): Promise<Array<string>> => {
    const { setInbox } = await import('../modules/sessions/inbox');
    const messages: Array<string> = [];
    setInbox(sessionId, async (text) => {
      messages.push(text);
    });
    return messages;
  };

  // Collection passes until the session has been sent `count` messages.
  const collectUntil = async (messages: Array<string>, count = 1): Promise<void> => {
    const { collectDetachedJobs } = await import('../modules/sessions/sshJobs');
    for (let tries = 0; tries < 40 && messages.length < count; tries += 1) {
      await collectDetachedJobs();
      if (messages.length < count) await Bun.sleep(50);
    }
  };

  // What a hub that restarts does before it collects (main.ts): its connections are gone and the
  // rows its process left running are marked interrupted.
  const restartHub = async (): Promise<void> => {
    const { closeAllServerConnections } = await import('../modules/hostAccess/serverConnector');
    const { interruptRunning } = await import('../modules/hostAccess/audit');
    await closeAllServerConnections();
    await interruptRunning();
  };

  const detachedRows = async (agent: number): Promise<Array<LoggedRow & { detached: boolean }>> => {
    const { sequelize } = await import('../database/models');
    return sequelize.query<LoggedRow & { detached: boolean }>(
      `SELECT "id", "status", "command", "output", "exitCode", "truncated", "serverId", "grantId",
              "agentId", "sessionId", "level", "detached"
         FROM "hostCommands" WHERE "agentId" = $1 AND "detached" ORDER BY "id"`,
      { bind: [agent], type: QueryTypes.SELECT },
    );
  };

  const jobIdOf = (answer: Called): string => {
    const jobId = /job ([0-9a-f-]{36})/.exec(answer.text)?.[1];
    if (jobId === undefined) throw new Error(`no job id in: ${answer.text}`);
    return jobId;
  };

  // One detached command is followed through a hub restart in three tests that share it, so each
  // stays inside the test time limit: the world and its first connection are made in the hooks, not
  // in a test. A failure of the first leaves the others without their command.
  describe('across a hub restart', () => {
    let w: World;
    let messages: Array<string>;
    let gate = '';
    let jobId = '';

    beforeAll(async () => {
      w = await world();
      messages = await inboxOf(w.sessionId);
      // the first connection to the server is the slow one; the tests then find it open
      expect((await w.call({ server: w.server.name, command: 'true' })).error).toBe(false);
    });

    afterAll(async () => {
      await onServer(`rm -f ${gate}`);
    });

    // High tier (data integrity, state machine). Bug caught: an answer that waits for the command,
    // or a row that does not show it pending.
    test('is answered at once with its job, and its row is pending', async () => {
      gate = sentinel();
      const answer = await w.call({
        server: w.server.name,
        command: `while [ ! -e ${gate} ]; do sleep 0.05; done; echo out; echo err >&2; exit 3`,
        detached: true,
      });
      expect(answer.error).toBe(false);
      expect(answer.text).not.toContain('Exit code');
      jobId = jobIdOf(answer);
      expect(await detachedRows(w.agent)).toMatchObject([
        { status: 'detachedPending', exitCode: null, serverId: w.server.id, level: 'admin' },
      ]);
    });

    // High tier (state machine). Bug caught: a detached command that dies with the connection or
    // the hub, or a row that a restart marks interrupted.
    test('is still running, and its row pending, after the hub restarts', async () => {
      await restartHub();
      expect((await detachedRows(w.agent))[0]?.status).toBe('detachedPending');
      const { collectDetachedJobs } = await import('../modules/sessions/sshJobs');
      // still running: nothing is closed or sent
      expect(await collectDetachedJobs()).toBe(0);
      expect(messages).toEqual([]);
    });

    // High tier (data integrity). Bug caught: a result that is not collected after a restart, or is
    // collected with the wrong exit code, streams or log row; a job folder left on the server.
    test('has its result delivered and logged once it ends, and its folder removed', async () => {
      expect((await onServer(`touch ${gate}`)).error).toBe(false);
      await collectUntil(messages);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(jobId);
      expect(messages[0]).toContain('Exit code: 3');
      expect(messages[0]).toContain('--- stdout ---\nout\n');
      expect(messages[0]).toContain('--- stderr ---\nerr');
      expect(await detachedRows(w.agent)).toMatchObject([
        { status: 'done', exitCode: 3, output: 'out\n--- stderr ---\nerr\n', truncated: false },
      ]);
      const left = await w.call({
        server: w.server.name,
        command: 'ls "$HOME/.cache/chief-hub-jobs"',
      });
      expect(left.text).not.toContain(jobId);
    });
  });

  // High tier (authorization). Bug caught: a result that is dropped, or a collection that is
  // refused, because the agent's access ended after the command was started.
  test('is collected after the agent access has ended', async () => {
    const w = await world();
    const messages = await inboxOf(w.sessionId);
    const started = await w.call({ server: w.server.name, command: 'echo late', detached: true });
    expect(started.error).toBe(false);
    await h.api(w.user, 'DELETE', `${api}/agents/${w.agent}/ssh-access`);
    expect((await w.call({ server: w.server.name, command: 'true' })).text).toContain(
      'no live SSH access',
    );
    await collectUntil(messages);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('--- stdout ---\nlate\n');
    expect((await detachedRows(w.agent))[0]?.status).toBe('done');
  });

  // High tier (untrusted input, caps). Bug caught: a detached command that fills the server's disk
  // or the log with output past the cap an attached run keeps, or reports an exit code for a
  // command the cap ended.
  test('keeps each stream to the cap and reports no exit code when it was cut', async () => {
    const w = await world();
    const messages = await inboxOf(w.sessionId);
    await w.call({
      server: w.server.name,
      command: "head -c 70000 /dev/zero | tr '\\0' a",
      detached: true,
    });
    await collectUntil(messages);
    expect(messages[0]).toContain('Exit code: none');
    expect(messages[0]).toContain('Truncated: yes');
    const [row] = await detachedRows(w.agent);
    expect(row).toMatchObject({ status: 'done', exitCode: null, truncated: true });
    expect(row?.output?.length).toBeLessThanOrEqual(64 * 1024);
  });

  // High tier (state machine). Bug caught: a pending row whose job never started (the hub died
  // while starting it) that stays pending for ever, or one closed without telling the session.
  test('a job that left no folder on the server is closed as failed and the session told', async () => {
    const w = await world();
    const messages = await inboxOf(w.sessionId);
    const { beginCommand } = await import('../modules/hostAccess/audit');
    const begun = await beginCommand({
      userId: w.user,
      sessionId: w.sessionId,
      agentId: w.agent,
      level: 'admin',
      serverId: w.server.id,
      grantId: null,
      probe: null,
      command: 'never started',
      reason: null,
      detached: true,
      jobId: crypto.randomUUID(),
    });
    expect(begun.ok).toBe(true);
    await collectUntil(messages);
    expect(messages[0]).toContain('has no result');
    expect(messages[0]).toContain('never started');
    expect((await detachedRows(w.agent))[0]?.status).toBe('failed');
  });
});

describe('ssh_fetch', () => {
  // A 1 x 1 PNG, the smallest file share_image decodes
  const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  // the sandbox /tmp this run's agent would have, noted for the world's session
  const sandboxOf = async (w: World): Promise<RunScratch> => {
    const root = await mkdtemp(join(tmpdir(), 'ssh-fetch-test-'));
    const scratch = {
      tmp: join(root, 'tmp'),
      home: { inside: '/home/agent', outside: join(root, 'home') },
    };
    await mkdir(scratch.tmp);
    await mkdir(scratch.home.outside);
    noteRunScratch(w.sessionId, scratch);
    return scratch;
  };

  const fetchedFolders = async (scratch: RunScratch): Promise<Array<string>> =>
    readdir(join(scratch.tmp, 'ssh-fetch')).catch(() => []);

  // High tier (authorization, untrusted input). Bug caught: a copy that corrupts the bytes or lands
  // where the agent cannot Read it or share_image it (the point of the tool), or one that is not in
  // the server command log.
  test('copies the file byte for byte into the sandbox /tmp, where share_image takes it, and logs it', async () => {
    const w = await world();
    const scratch = await sandboxOf(w);
    const remote = `${sentinel()}-shot.png`;
    await onServer(`echo ${PNG_BASE64} | base64 -d > ${remote}`);
    const bytes = Buffer.from(PNG_BASE64, 'base64');

    const fetched = await w.fetch({ server: w.server.name, path: remote });
    expect(fetched.error, fetched.text).toBe(false);
    const shown = /to (\/tmp\/ssh-fetch\/[^\s]+-shot\.png)/.exec(fetched.text)?.[1] ?? '';
    expect(shown).not.toBe('');
    expect(fetched.text).toContain(`Copied ${bytes.length} bytes`);
    const stored = await readFile(join(scratch.tmp, shown.replace('/tmp/', '')));
    expect(createHash('sha256').update(stored).digest('hex')).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
    expect((await w.ops.shareImage(shown)).mime).toBe('image/png');

    const [row] = await logged(w.agent);
    expect(row).toMatchObject({
      status: 'done',
      level: 'admin',
      exitCode: 0,
      command: `ssh_fetch ${remote}`,
      serverId: w.server.id,
      sessionId: w.sessionId,
    });
    expect(row?.output).toContain(shown);
    forgetRunScratch(w.sessionId, scratch);
  });

  // High tier (authorization, untrusted input). Bug caught, one row each: a copy that runs for an
  // agent with no or observe access, for an unknown server, a wildcard or without a sandbox; a
  // missing file, a directory or a file over the 10 MB cap that is answered without its reason
  // or leaves a file behind; a call that runs and is not logged, or one refused before it ran that is.
  const refusals: Array<{
    name: string;
    setup?: Setup;
    sandbox?: boolean;
    serverName?: string;
    prepare?: string;
    // plant a symlink as the sandbox's ssh-fetch folder, to a folder outside it
    symlinkedFolder?: true;
    path: (folder: string) => string;
    reason: RegExp;
    logs: 'none' | 'failed';
  }> = [
    {
      name: 'the access is at observe',
      setup: { level: 'observe' },
      path: (f) => `${f}/a`,
      reason: /observe level/,
      logs: 'none',
    },
    {
      name: 'no access was granted',
      setup: { access: 'none' },
      path: (f) => `${f}/a`,
      reason: /no live SSH access/,
      logs: 'none',
    },
    {
      name: 'the session has no sandbox',
      sandbox: false,
      path: (f) => `${f}/a`,
      reason: /no running sandbox/,
      logs: 'none',
    },
    {
      name: 'the server is unknown',
      serverName: 'no such box',
      path: (f) => `${f}/a`,
      reason: /no server named/,
      logs: 'none',
    },
    { name: 'the path has a wildcard', path: (f) => `${f}/*`, reason: /wildcard/, logs: 'none' },
    {
      name: 'the file is missing',
      path: (f) => `${f}/missing.png`,
      reason: /there is no file at/,
      logs: 'failed',
    },
    {
      name: 'the path is a directory',
      prepare: 'mkdir -p F/dir',
      path: (f) => `${f}/dir`,
      reason: /directory or not a regular file/,
      logs: 'failed',
    },
    {
      name: 'the sandbox ssh-fetch folder is a symlink',
      prepare: 'echo hi > F/a.txt',
      symlinkedFolder: true,
      path: (f) => `${f}/a.txt`,
      reason: /not a symlink/,
      logs: 'failed',
    },
    {
      name: 'the file is over 10 MB',
      prepare: 'head -c 11000000 /dev/zero > F/big.bin',
      path: (f) => `${f}/big.bin`,
      reason: /larger than the 10 MB/,
      logs: 'failed',
    },
  ];

  test.each(refusals)('is refused, keeping nothing, when $name', async (row) => {
    const w = await world(row.setup);
    const scratch = row.sandbox === false ? null : await sandboxOf(w);
    const folder = sentinel();
    await onServer(
      `mkdir -p ${folder}${row.prepare === undefined ? '' : ` && ${row.prepare.replaceAll('F', folder)}`}`,
    );
    const outside = scratch === null ? null : join(scratch.tmp, '..', 'outside');
    if (scratch !== null && outside !== null && row.symlinkedFolder === true) {
      await mkdir(outside);
      await symlink(outside, join(scratch.tmp, 'ssh-fetch'));
    }
    const refused = await w.fetch({
      server: row.serverName ?? w.server.name,
      path: row.path(folder),
    });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(row.reason);
    if (scratch !== null && outside !== null) {
      expect(await fetchedFolders(scratch)).toEqual([]);
      // nothing went through the symlink either
      expect(await readdir(outside).catch(() => [])).toEqual([]);
      forgetRunScratch(w.sessionId, scratch);
    }
    const rows = await logged(w.agent);
    if (row.logs === 'none') expect(rows).toEqual([]);
    else expect(rows.map(({ status }) => status)).toEqual(['failed']);
  });
});
