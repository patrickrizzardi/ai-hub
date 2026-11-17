import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import {
  beginCommand,
  capUtf8Bytes,
  failCommand,
  findCommand,
  finishCommand,
  interruptRunning,
  listCommands,
  pendingDetachedCommands,
} from '../modules/hostAccess/audit';
import type { BeginCommandInput } from '../modules/hostAccess/audit';
import { setRowUpdatePublisher } from '../modules/library/rowUpdated';
import { hostCommandOutputMaxBytes } from '../../shared/validation/HostCommand';
import { startHarness, TEST_GITHUB_TOKEN } from './harness';
import type { Harness } from './harness';

/*
 * The host command audit log (modules/hostAccess/audit.ts, transport/http/host.ts; card #337)
 * through a real database and the real HTTP layer. High tier (secrets, data integrity, authz): the
 * log is where a secret an agent met on the host would outlive the command, so every path that
 * stores or returns text is held to the scrub, the cap and the order (row first, command second).
 */

const MAX_BYTES = hostCommandOutputMaxBytes;

let harness: Harness;
let owner = 0;
let other = 0;
// a server and an access grant of each user: the log's keys (migration 105) refuse ids that name none
const owned = { server: 0, grant: 0 };
const others = { server: 0, grant: 0 };
const published: Array<{ userId: number; row: { id: number; output: string | null } }> = [];

beforeAll(async () => {
  harness = await startHarness();
  owner = await harness.newUser();
  other = await harness.newUser();
  await harness.newGitToken(owner);
  for (const [user, into] of [
    [owner, owned],
    [other, others],
  ] as const) {
    const { default: Server } = await import('../database/models/Server');
    const { default: SshAccess } = await import('../database/models/SshAccess');
    into.server = (
      await Server.create({
        userId: user,
        name: 'box',
        host: 'box.example.com',
        port: 22,
        sshUser: 'ops',
      })
    ).id;
    into.grant = (
      await SshAccess.create({
        userId: user,
        agentId: await harness.newAgent(user, { name: 'ops agent' }),
        kind: 'base',
        level: 'admin',
        until: 'none',
      })
    ).id;
  }
  setRowUpdatePublisher((userId, message) => {
    if (message.type === 'rowUpdated' && message.kind === 'hostCommand') {
      published.push({ userId, row: message.row });
    }
  });
});

afterEach(() => {
  published.length = 0;
});

afterAll(async () => {
  await harness.stop();
});

const begin = async (fields: Partial<BeginCommandInput> = {}): Promise<number> => {
  const result = await beginCommand({
    userId: owner,
    sessionId: null,
    agentId: null,
    level: 'admin',
    serverId: owned.server,
    grantId: owned.grant,
    probe: null,
    command: 'uptime',
    reason: 'checking load',
    detached: false,
    ...fields,
  });
  if (!result.ok) throw result.error;
  return result.value;
};

interface StoredRow {
  status: string;
  command: string | null;
  reason: string | null;
  output: string | null;
  truncated: boolean;
  exitCode: number | null;
  finishedAt: Date | null;
  bytes: number | null;
}

const stored = async (id: number): Promise<StoredRow> => {
  const [row] = await sequelize.query<StoredRow>(
    `SELECT "status", "command", "reason", "output", "truncated", "exitCode", "finishedAt",
            octet_length("output") AS "bytes"
       FROM "hostCommands" WHERE "id" = $1`,
    { bind: [id], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('no such row');
  return row;
};

describe('the order: the row exists before the command runs', () => {
  // Bug caught: a command that runs with no row (or a row written after it), so a command that
  // crashed the hub, or a transport that never answered, leaves no trace. High tier (audit).
  test('beginCommand leaves a running row with no output and no end', async () => {
    const id = await begin();
    expect(await stored(id)).toMatchObject({
      status: 'running',
      output: null,
      finishedAt: null,
      truncated: false,
      command: 'uptime',
    });
    expect(published.map((message) => message.row.id)).toEqual([id]);
  });
});

describe('scrubbing', () => {
  // Bug caught: a known secret stored in the command, the reason or the output, or handed back to
  // the caller (and so to the agent, the transcript and the websocket) in clear. High tier (secrets).
  test('a known value is replaced in the stored row, the returned text and the pushed row', async () => {
    const id = await begin({
      command: `curl -H "Authorization: ${TEST_GITHUB_TOKEN}" example`,
      reason: `using ${TEST_GITHUB_TOKEN}`,
    });
    const finished = await finishCommand(id, {
      exitCode: 0,
      output: `token=${TEST_GITHUB_TOKEN}\nsecond ${TEST_GITHUB_TOKEN}`,
    });
    if (!finished.ok) throw finished.error;

    const row = await stored(id);
    const everything = JSON.stringify([row, finished.value, published]);
    expect(everything).not.toContain(TEST_GITHUB_TOKEN);
    expect(row.command).toMatch(/^curl -H "Authorization: \[secret: [^\]]+\]" example$/);
    expect(row.reason).toMatch(/^using \[secret: [^\]]+\]$/);
    expect(row.output).toBe(finished.value.output);
    expect(finished.value.output).toMatch(/^token=\[secret: [^\]]+\]\nsecond \[secret: [^\]]+\]$/);
    expect(row.status).toBe('done');
    expect(row.exitCode).toBe(0);
  });

  // Bug caught: the redactor cached from an earlier load, so a value saved while the command was
  // running comes out in clear; or the command, stored scrubbed with the values held at begin,
  // shown in clear by the push, the detail or the list once the value is saved. High tier (secrets).
  test('a value saved after the row was begun is scrubbed from the output and every read', async () => {
    const projectId = await harness.newProject(owner, 'late');
    const late = `late-secret-${crypto.randomUUID()}`;
    const id = await begin({ command: `echo ${late}`, reason: `uses ${late}` });
    const saved = await harness.api(owner, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId,
      name: 'LATE_KEY',
      envName: 'LATE_KEY',
      value: late,
    });
    expect(saved.status).toBe(201);
    const finished = await finishCommand(id, { exitCode: 0, output: `found ${late}` });
    if (!finished.ok) throw finished.error;
    expect(finished.value.output).toBe('found [secret: LATE_KEY]');
    expect((await stored(id)).output).toBe('found [secret: LATE_KEY]');
    const detail = await harness.api(owner, 'GET', `/api/v1/host/commands/${id}`);
    const page = await harness.api(owner, 'GET', '/api/v1/host/commands?limit=100');
    expect(detail.status).toBe(200);
    expect(page.status).toBe(200);
    expect(detail.json).toMatchObject({
      command: 'echo [secret: LATE_KEY]',
      reason: 'uses [secret: LATE_KEY]',
    });
    expect(JSON.stringify([published.at(-1), detail.json, page.json])).not.toContain(late);
  });

  // Bug caught: the detail showing the stored output as it was written, so a value saved after the
  // row ended (stored in clear then) stays readable in it. High tier (secrets).
  test('a value saved after the row ended is hidden in the detail output', async () => {
    const projectId = await harness.newProject(owner, 'after');
    const after = `zq-after-secret-${crypto.randomUUID()}`;
    const id = await begin();
    const finished = await finishCommand(id, { exitCode: 0, output: `found ${after}` });
    if (!finished.ok) throw finished.error;
    expect(finished.value.output).toBe(`found ${after}`);
    const saved = await harness.api(owner, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId,
      name: 'AFTER_KEY',
      envName: 'AFTER_KEY',
      value: after,
    });
    expect(saved.status).toBe(201);
    const detail = await harness.api(owner, 'GET', `/api/v1/host/commands/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.output).toBe('found [secret: AFTER_KEY]');
  });

  // Bug caught: a cut output read back with `text` instead of `settled`: its stored tail, the first
  // part of a value saved since, no exact match catches, so it stays in clear. High tier (secrets).
  test("a cut output's tail that starts a value saved since is dropped on read", async () => {
    const projectId = await harness.newProject(owner, 'tail');
    const tail = `zq-tail-secret-${crypto.randomUUID()}`;
    const id = await begin();
    const finished = await finishCommand(id, {
      exitCode: 0,
      output: `head ${tail.slice(0, -4)}`,
      truncated: true,
    });
    if (!finished.ok) throw finished.error;
    const saved = await harness.api(owner, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId,
      name: 'TAIL_KEY',
      envName: 'TAIL_KEY',
      value: tail,
    });
    expect(saved.status).toBe(201);
    const detail = await harness.api(owner, 'GET', `/api/v1/host/commands/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json).toMatchObject({ output: 'head ', truncated: true });
  });

  // Bug caught: an error message (a transport's, which can echo the command line) stored raw.
  test('failCommand scrubs the error text it stores and returns', async () => {
    const id = await begin();
    const failed = await failCommand(id, `ssh refused for ${TEST_GITHUB_TOKEN}`);
    if (!failed.ok) throw failed.error;
    expect(failed.value.output).toMatch(/^ssh refused for \[secret: [^\]]+\]$/);
    expect(await stored(id)).toMatchObject({
      status: 'failed',
      output: failed.value.output,
      exitCode: null,
    });
  });

  // Bug caught: a secret split by the 256 KiB cut: scrubbed after the cut it would no longer match
  // and its first half would be stored. High tier (secrets).
  test('the scrub comes before the cut', async () => {
    const id = await begin();
    const output = 'a'.repeat(MAX_BYTES - 10) + TEST_GITHUB_TOKEN;
    const finished = await finishCommand(id, { exitCode: 0, output });
    if (!finished.ok) throw finished.error;
    expect(finished.value.output).not.toContain(TEST_GITHUB_TOKEN.slice(0, 8));
    expect(finished.value.output.startsWith('a'.repeat(MAX_BYTES - 10))).toBe(true);
  });

  // Bug caught: output the caller cut itself (truncated: true) storing or returning a secret in
  // clear: the start of one the cut split (no exact match catches it), or a whole one at the end
  // or inside the text (a cut path that drops the tail but forgets the scrub). High tier (secrets). The boundaries: one character of the
  // value, all but its last character, the whole value at the end, the whole value mid-text.
  const CUT_CASES: Array<{ name: string; output: () => string; expected: string }> = [
    {
      name: 'its first character',
      output: () => `head ${TEST_GITHUB_TOKEN.slice(0, 1)}`,
      expected: 'head ',
    },
    {
      name: 'all but its last character',
      output: () => `head ${TEST_GITHUB_TOKEN.slice(0, -1)}`,
      expected: 'head ',
    },
    {
      name: 'the whole value at the end',
      output: () => `head ${TEST_GITHUB_TOKEN}`,
      expected: 'head [secret: GitHub token]',
    },
    {
      name: 'the whole value mid-text',
      output: () => `head ${TEST_GITHUB_TOKEN} |`,
      expected: 'head [secret: GitHub token] |',
    },
  ];
  for (const { name, output, expected } of CUT_CASES) {
    test(`a caller's cut at ${name} of a secret keeps none of it`, async () => {
      const id = await begin();
      const finished = await finishCommand(id, { exitCode: 0, output: output(), truncated: true });
      if (!finished.ok) throw finished.error;
      expect(finished.value).toEqual({ output: expected, truncated: true });
      expect(await stored(id)).toMatchObject({ output: expected, truncated: true });
    });
  }
});

describe('the 256 KiB cap', () => {
  const CASES: Array<{ name: string; output: string; truncated: boolean; bytes: number }> = [
    { name: 'empty', output: '', truncated: false, bytes: 0 },
    { name: 'exactly the cap', output: 'a'.repeat(MAX_BYTES), truncated: false, bytes: MAX_BYTES },
    { name: 'one byte over', output: 'a'.repeat(MAX_BYTES + 1), truncated: true, bytes: MAX_BYTES },
    // 2-byte characters: the cap falls between the bytes of the last one it would keep
    {
      name: 'a 2-byte character straddling the cap',
      output: `a${'é'.repeat(MAX_BYTES / 2)}`,
      truncated: true,
      bytes: MAX_BYTES - 1,
    },
    // 4-byte characters: the cap falls inside one
    {
      name: 'a 4-byte character straddling the cap',
      output: `ab${'😀'.repeat(MAX_BYTES / 4)}`,
      truncated: true,
      bytes: MAX_BYTES - 2,
    },
  ];

  // Bug caught: output stored past the cap (the table would refuse the insert and the result be
  // lost), cut in the middle of a character (invalid UTF-8 / a refused write), or a cut that is not
  // flagged. High tier (data integrity).
  for (const { name, output, truncated, bytes } of CASES) {
    test(`${name}`, async () => {
      const id = await begin();
      const finished = await finishCommand(id, { exitCode: 0, output });
      if (!finished.ok) throw finished.error;
      expect(finished.value.truncated).toBe(truncated);
      const row = await stored(id);
      expect(row.truncated).toBe(truncated);
      expect(row.bytes ?? 0).toBe(bytes);
      expect(row.output).not.toContain('�');
    });
  }

  // Bug caught: a caller that already cut its output losing the flag.
  test('truncated stays true when the caller cut the output first', async () => {
    const id = await begin();
    const finished = await finishCommand(id, { exitCode: 0, output: 'short', truncated: true });
    if (!finished.ok) throw finished.error;
    expect(await stored(id)).toMatchObject({ output: 'short', truncated: true });
  });

  // Bug caught: the cap applied to the text as the command wrote it, so a scrub that makes the text
  // longer (an 8-character value becomes `[secret: <name>]`) pushes a text that fit past 256 KiB,
  // which the table refuses and the result of a command that ran is lost. High tier (data integrity).
  test('the cap applies to the scrubbed text', async () => {
    const projectId = await harness.newProject(owner, 'cap');
    const shortValue = crypto.randomUUID().slice(0, 8);
    const saved = await harness.api(owner, 'POST', '/api/v1/secrets', {
      kind: 'project',
      projectId,
      name: 'CAP_TEST_SECRET_WITH_A_LONG_NAME',
      envName: 'CAP_TEST_SECRET_WITH_A_LONG_NAME',
      value: shortValue,
    });
    expect(saved.status).toBe(201);
    const marker = '[secret: CAP_TEST_SECRET_WITH_A_LONG_NAME]';
    const id = await begin();
    // exactly the cap as written; scrubbed it is longer
    const finished = await finishCommand(id, {
      exitCode: 0,
      output: shortValue.repeat(MAX_BYTES / shortValue.length),
    });
    if (!finished.ok) throw finished.error;
    expect(finished.value.truncated).toBe(true);
    const row = await stored(id);
    expect(row).toMatchObject({ truncated: true, bytes: MAX_BYTES });
    expect(row.output?.startsWith(marker)).toBe(true);
    expect(row.output).not.toContain(shortValue);
  });

  // Bug caught: the cut helper keeping a half character.
  test('capUtf8Bytes never splits a character', () => {
    expect(capUtf8Bytes('aé', 2)).toEqual({ text: 'a', truncated: true });
    expect(capUtf8Bytes('aé', 3)).toEqual({ text: 'aé', truncated: false });
    expect(capUtf8Bytes('😀', 3)).toEqual({ text: '', truncated: true });
    expect(capUtf8Bytes('abc', 0)).toEqual({ text: '', truncated: true });
  });

  // Bug caught: a NUL in the output (a binary file's) making the insert fail, which loses the
  // result of a command that ran.
  test('a NUL character is stored as U+FFFD', async () => {
    const id = await begin();
    const finished = await finishCommand(id, { exitCode: 0, output: 'a\u0000b' });
    if (!finished.ok) throw finished.error;
    expect((await stored(id)).output).toBe('a�b');
  });
});

describe('a row that ended never changes', () => {
  // Bug caught: a late or repeated result overwriting the first one in an audit trail, whichever
  // way the row ended (done, failed, or interrupted by a restart whose command then reports in).
  // High tier (data integrity).
  const ENDINGS: Array<{ ended: 'done' | 'failed' | 'interrupted'; output: string | null }> = [
    { ended: 'done', output: 'first' },
    { ended: 'failed', output: 'first error' },
    { ended: 'interrupted', output: null },
  ];
  for (const { ended, output } of ENDINGS) {
    test(`a row ${ended} is refused a later finish and a later fail`, async () => {
      const id = await begin();
      if (ended === 'done') await finishCommand(id, { exitCode: 0, output: 'first' });
      else if (ended === 'failed') await failCommand(id, 'first error');
      else {
        await sequelize.query(
          `UPDATE "hostCommands" SET "status" = 'interrupted', "finishedAt" = now() WHERE "id" = $1`,
          { bind: [id] },
        );
      }
      const again = await finishCommand(id, { exitCode: 1, output: 'second' });
      expect(again.ok ? null : again.error.kind).toBe('conflict');
      const failed = await failCommand(id, 'late error');
      expect(failed.ok ? null : failed.error.kind).toBe('conflict');
      expect(await stored(id)).toMatchObject({ status: ended, output });
    });
  }

  // Bug caught: a result for a command nobody begun being accepted.
  test('a finish of a missing id is notFound', async () => {
    const missing = await finishCommand(2_000_000_000, { exitCode: 0, output: 'x' });
    expect(missing.ok ? null : missing.error.kind).toBe('notFound');
  });

  // Bug caught: a detached run's result being refused after the hub restarted, so the result of a
  // command that did run is never recorded.
  test('a detachedPending row can still be finished', async () => {
    const id = await begin({ detached: true, jobId: crypto.randomUUID() });
    expect((await stored(id)).status).toBe('detachedPending');
    expect((await finishCommand(id, { exitCode: 0, output: 'late' })).ok).toBe(true);
    expect((await stored(id)).status).toBe('done');
  });

  // Bug caught: a detached run logged as running, so a restart marks it interrupted and its result
  // is never collected; or a detached row nobody can collect (no job id) or a job id on a command
  // that is not detached; or a pending row the collector does not find.
  test('a detached command is begun pending with its job id, and found until it ends', async () => {
    const jobId = crypto.randomUUID();
    const id = await begin({ detached: true, jobId });
    expect(await stored(id)).toMatchObject({ status: 'detachedPending' });
    const pending = await pendingDetachedCommands();
    expect(pending.ok ? pending.value.find((row) => row.id === id) : null).toMatchObject({
      userId: owner,
      serverId: owned.server,
      jobId,
      command: 'uptime',
    });
    await finishCommand(id, { exitCode: 0, output: 'done' });
    const after = await pendingDetachedCommands();
    expect(after.ok && after.value.some((row) => row.id === id)).toBe(false);
    const before = await countRows();
    for (const fields of [{ detached: true }, { detached: false, jobId: crypto.randomUUID() }]) {
      const refused = await beginCommand({
        userId: owner,
        sessionId: null,
        agentId: null,
        level: 'admin',
        serverId: owned.server,
        grantId: owned.grant,
        probe: null,
        command: 'uptime',
        reason: null,
        ...fields,
      });
      expect(refused.ok ? null : refused.error.kind).toBe('invalid');
    }
    expect(await countRows()).toBe(before);
  });
});

describe('interruptRunning', () => {
  // Bug caught: a row left running for ever after a restart, or a restart that closes a detached
  // run (which goes on without the hub) or rewrites a command that finished.
  test('marks only running rows interrupted', async () => {
    const running = await begin();
    const detached = await begin({ detached: true, jobId: crypto.randomUUID() });
    const done = await begin();
    await finishCommand(done, { exitCode: 0, output: 'ok' });

    const closed = await interruptRunning();
    expect(closed.ok && closed.value >= 1).toBe(true);
    expect(await stored(running)).toMatchObject({ status: 'interrupted' });
    expect((await stored(running)).finishedAt).not.toBeNull();
    expect((await stored(detached)).status).toBe('detachedPending');
    expect(await stored(done)).toMatchObject({ status: 'done', output: 'ok' });
  });
});

describe('begin refuses input the log cannot hold', () => {
  // Bug caught: a row with the wrong shape for its level (an observe with no probe, an admin
  // command with no command), which the command then runs under. Nothing is written.
  test('a row of the wrong shape for its level is refused and nothing is written', async () => {
    const before = await countRows();
    const noProbe = await beginCommand({
      userId: owner,
      sessionId: null,
      agentId: null,
      level: 'observe',
      serverId: null,
      grantId: null,
      probe: null,
      command: 'df',
      reason: null,
      detached: false,
    });
    expect(noProbe.ok ? null : noProbe.error.kind).toBe('invalid');
    const noCommand = await beginCommand({
      userId: owner,
      sessionId: null,
      agentId: null,
      level: 'admin',
      serverId: owned.server,
      grantId: owned.grant,
      probe: null,
      command: null,
      reason: 'why',
      detached: false,
    });
    expect(noCommand.ok ? null : noCommand.error.kind).toBe('invalid');
    expect(await countRows()).toBe(before);
  });

  // Bug caught: an exit code the INTEGER column cannot hold (or a non-integer) reaching the
  // database, which answers a generic 'failed' that names nothing and leaves the row running, so the
  // result of a command that did run is lost. High tier (input validation, data integrity).
  const BAD_EXIT_CODES = [2 ** 31, -(2 ** 31) - 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
  for (const exitCode of BAD_EXIT_CODES) {
    test(`a finish with exit code ${exitCode} is invalid, names exitCode and leaves the row running`, async () => {
      const id = await begin();
      const result = await finishCommand(id, { exitCode, output: 'x' });
      expect(result.ok ? null : result.error.kind).toBe('invalid');
      expect(result.ok ? [] : [...new Set(result.error.issues.map((issue) => issue.path))]).toEqual(
        ['exitCode'],
      );
      expect((await stored(id)).status).toBe('running');
    });
  }

  // Bug caught: an id that is not a positive integer reaching the database as a bind.
  test('a finish or fail with a bad id is invalid and names id', async () => {
    const finished = await finishCommand(1.5, { exitCode: 0, output: 'x' });
    expect(finished.ok ? [] : finished.error.issues.map((issue) => issue.path)).toEqual(['id']);
    const failed = await failCommand(0, 'x');
    expect(failed.ok ? [] : failed.error.issues.map((issue) => issue.path)).toEqual(['id']);
  });

  // Bug caught: the validation refusing a code the column does hold.
  test('the 32-bit limits of exitCode are stored as given', async () => {
    const high = await begin();
    expect((await finishCommand(high, { exitCode: 2 ** 31 - 1, output: 'x' })).ok).toBe(true);
    expect((await stored(high)).exitCode).toBe(2 ** 31 - 1);
    const low = await begin();
    expect((await finishCommand(low, { exitCode: -(2 ** 31), output: 'x' })).ok).toBe(true);
    expect((await stored(low)).exitCode).toBe(-(2 ** 31));
  });

  // Bug caught: a database error thrown past the module boundary (an agent id that is not the
  // user's) instead of answered as a value.
  test('a refused write is a value, not a throw', async () => {
    const result = await beginCommand({
      userId: owner,
      sessionId: null,
      agentId: 2_000_000_000,
      level: 'admin',
      serverId: owned.server,
      grantId: owned.grant,
      probe: null,
      command: 'uptime',
      reason: null,
      detached: false,
    });
    expect(result.ok ? null : result.error.kind).toBe('failed');
  });
});

const countRows = async (): Promise<number> => {
  const [row] = await sequelize.query<{ rowCount: number }>(
    'SELECT count(*)::int AS "rowCount" FROM "hostCommands"',
    { type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('count of hostCommands returned no row');
  return row.rowCount;
};

describe('a redactor that cannot be loaded', () => {
  // The redactor loads the user's values from the `secrets` table; a table that cannot be read is
  // the database failing, which the module must answer as a value. The scratch database is this
  // file's own, and the table is put back whatever the test does.
  const withoutSecretsTable = async (work: () => Promise<void>): Promise<void> => {
    await sequelize.query('ALTER TABLE "secrets" RENAME TO "secretsHidden"');
    try {
      await work();
    } finally {
      await sequelize.query('ALTER TABLE "secretsHidden" RENAME TO "secrets"');
    }
  };

  // Bug caught: a read that falls back to the stored text (or an empty redactor) when the values
  // cannot be loaded, showing text not scrubbed with the current values; or a refusal that still
  // stores or pushes the end of a row. High tier (secrets).
  test('a list, a detail and the end of a row answer a failure and show nothing', async () => {
    const ended = await begin({ command: 'echo done-marker' });
    await finishCommand(ended, { exitCode: 0, output: 'done-marker' });
    const toEnd = await begin();
    published.length = 0;
    await withoutSecretsTable(async () => {
      const page = await listCommands(owner, { limit: '100' });
      const detail = await findCommand(owner, ended);
      const finishing = await finishCommand(toEnd, { exitCode: 0, output: 'late' });
      expect(page.ok ? null : page.error.kind).toBe('failed');
      expect(detail.ok ? null : detail.error.kind).toBe('failed');
      expect(finishing.ok ? null : finishing.error.kind).toBe('failed');
    });
    // the refused end stored and pushed nothing: the row is still running, to be interrupted
    expect(await stored(toEnd)).toMatchObject({ status: 'running', output: null });
    expect(published).toEqual([]);
  });

  // Bug caught: a command logged although the values to scrub it with could not be loaded, which
  // would store it unscrubbed; the command must not run. High tier (secrets).
  test('a begin is refused and writes nothing', async () => {
    const before = await countRows();
    await withoutSecretsTable(async () => {
      const result = await beginCommand({
        userId: owner,
        sessionId: null,
        agentId: null,
        level: 'admin',
        serverId: owned.server,
        grantId: owned.grant,
        probe: null,
        command: `echo ${TEST_GITHUB_TOKEN}`,
        reason: null,
        detached: false,
      });
      expect(result.ok ? null : result.error.kind).toBe('failed');
    });
    expect(await countRows()).toBe(before);
  });
});

describe('GET /api/v1/host/commands', () => {
  const list = async (user: number, query = ''): Promise<{ status: number; json: any }> =>
    harness.api(user, 'GET', `/api/v1/host/commands${query}`);

  // Bug caught: the log still limited to one user (the first design), so every other user's own
  // commands are refused; and a row losing the server and grant it names, or still carrying the
  // dropped adminSessionId. High tier (authz, data integrity).
  test('any user reads their own log, rows carry serverId and grantId', async () => {
    const id = await begin({ userId: other, serverId: others.server, grantId: others.grant });
    const read = await harness.api(other, 'GET', `/api/v1/host/commands/${id}`);
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({
      id,
      serverId: others.server,
      grantId: others.grant,
      status: 'running',
    });
    expect(read.json).not.toHaveProperty('adminSessionId');
    const page = await list(other);
    expect(page.status).toBe(200);
    expect(page.json.commands[0]).toMatchObject({
      id,
      serverId: others.server,
      grantId: others.grant,
    });
  });

  // Bug caught: another user's commands in the list or the detail (a second user's rows in the
  // table). High tier (authz, cross-user). Split from the paging test to stay well inside the
  // suite's 1 second limit under load.
  test("a user's list and detail never hold another user's row", async () => {
    const mine = await begin({ command: 'echo mine' });
    await finishCommand(mine, { exitCode: 0, output: 'out mine' });
    const theirs = await begin({ userId: other, command: 'whoami' });

    const ownIds = (await list(owner, '?limit=100')).json.commands.map(
      (row: { id: number }) => row.id,
    );
    expect(ownIds).toContain(mine);
    expect(ownIds).not.toContain(theirs);
    // the detail has the output; another user's row is not found, though it exists
    expect((await harness.api(owner, 'GET', `/api/v1/host/commands/${mine}`)).json.output).toBe(
      'out mine',
    );
    expect((await harness.api(owner, 'GET', `/api/v1/host/commands/${theirs}`)).status).toBe(404);
    const theirIds = (await list(other, '?limit=100')).json.commands.map(
      (row: { id: number }) => row.id,
    );
    expect(theirIds).toContain(theirs);
    expect(theirIds).not.toContain(mine);
    expect((await harness.api(other, 'GET', `/api/v1/host/commands/${mine}`)).status).toBe(404);
  });

  // Bug caught: a page that repeats or skips a row, or a cursor that is not the last id shown; a
  // list that carries outputs (a page of them could weigh megabytes).
  test('pages newest first by the cursor, without outputs', async () => {
    const ids = [await begin(), await begin(), await begin()];
    const first = await list(owner, '?limit=2');
    expect(first.status).toBe(200);
    expect(first.json.commands.map((row: { id: number }) => row.id)).toEqual([ids[2], ids[1]]);
    expect(first.json.nextBefore).toBe(ids[1]);
    expect(first.json.commands[0]).not.toHaveProperty('output');
    const second = await list(owner, `?limit=2&before=${first.json.nextBefore}`);
    expect(second.json.commands[0].id).toBe(ids[0]);
  });

  // Bug caught: an unbounded or malformed page parameter reaching the query.
  test('refuses a limit past 100 and a malformed cursor with 400', async () => {
    expect((await list(owner, '?limit=101')).status).toBe(400);
    expect((await list(owner, '?before=abc')).status).toBe(400);
  });
});
