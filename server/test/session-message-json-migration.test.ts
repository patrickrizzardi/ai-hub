import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import type { Transaction } from 'sequelize';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Migration 32 (sessionMessages.payload becomes `json`) on a database that already holds
 * transcripts, rolled back and applied again; then the session store's round trip on the migrated
 * column. High tier (migration, data integrity): each case names the bug it catches. Run with the
 * compose stack up: see harness.ts.
 *
 * The round trip is the bug that shipped: with `jsonb` a stored tool call came back with its
 * input's keys reordered, the CLI sent it to the model that way on resume, and the prompt cache
 * missed from there on. It fails against the jsonb column (checked by running it with migration 32
 * rolled back).
 */

const TARGET = '32-session-message-json';

let db: ScratchDatabase;
let migrations: typeof import('../database/migration-utils');

// oxlint-disable-next-line typescript/no-explicit-any -- rows come back as whatever the SQL selects
const rows = async (sql: string, bind: Array<unknown> = []): Promise<Array<any>> => {
  const [result] = await db.sequelize.query(sql, { bind });
  return result;
};

const run = async (name: string, direction: 'up' | 'down'): Promise<void> => {
  const migration = await migrations.loadMigration(name);
  await db.sequelize.transaction(async (transaction: Transaction) =>
    migration[direction](transaction),
  );
};

const payloadType = async (): Promise<string> => {
  const [row] = await rows(
    `SELECT data_type FROM information_schema.columns
     WHERE table_name = 'sessionMessages' AND column_name = 'payload'`,
  );
  return (row as { data_type: string }).data_type;
};

const sessionId = crypto.randomUUID();

// Transcript entries in the shapes the CLI writes: an assistant entry with tool calls whose inputs
// have several keys in the CLI's own order (Edit, Write, Grep with its dash keys), a tool result,
// text with escapes and non-ASCII, and a nested object with a key that looks like a number.
const entries = (): Array<SessionStoreEntry> => [
  {
    type: 'user',
    uuid: crypto.randomUUID(),
    timestamp: '2026-10-29T06:00:01.000Z',
    message: { role: 'user', content: 'Edit b.txt, then write c.txt and grep for "delta"' },
  },
  {
    type: 'assistant',
    uuid: crypto.randomUUID(),
    timestamp: '2026-10-29T06:00:02.000Z',
    message: {
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [
        {
          type: 'tool_use',
          id: 'toolu_01',
          name: 'Edit',
          input: { file_path: '/w/b.txt', old_string: 'delta = 4', new_string: 'delta = 40' },
        },
        {
          type: 'tool_use',
          id: 'toolu_02',
          name: 'Write',
          input: { file_path: '/w/c.txt', content: 'line one\n\ttabbed "quoted" é ✓\n' },
        },
        {
          type: 'tool_use',
          id: 'toolu_03',
          name: 'Grep',
          input: { pattern: 'delta', path: '/w', output_mode: 'content', '-n': true, '-C': 2 },
        },
      ],
      usage: { input_tokens: 3, cache_read_input_tokens: 4029, cache_creation_input_tokens: 127 },
    },
  },
  {
    type: 'user',
    uuid: crypto.randomUUID(),
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: 'ok', is_error: false }],
    },
    toolUseResult: { zebra: 1, alpha: { '10': 'ten', '2': 'two', beta: null } },
  },
];

beforeAll(async () => {
  db = await startScratchDatabase();
  migrations = await import('../database/migration-utils');
  for (const name of await migrations.listMigrations()) {
    if (name === TARGET) break;
    await run(name, 'up');
  }
  const [user] = await rows(
    `INSERT INTO "users" ("email", "password", "name", "createdAt", "updatedAt")
     VALUES ('m@test.local', 'x', 'm', now(), now()) RETURNING "id"`,
  );
  const [account] = await rows(
    `INSERT INTO "accounts" ("userId", "token", "weeklyReset", "createdAt", "updatedAt")
     VALUES ($1, 't', now(), now(), now()) RETURNING "id"`,
    [user.id],
  );
  await rows(
    `INSERT INTO "sessions" ("id", "accountId", "userId", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [sessionId, account.id, user.id],
  );
}, 120_000);

afterAll(async () => {
  await db.stop();
}, 60_000);

describe('migration 32', () => {
  // High tier. Bug caught: a stored entry changed or lost by the type change in either direction,
  // an up that fails on a column already of its type (a rerun), or a down that leaves `json`.
  test('keeps every stored entry through up, down and up again, and reruns cleanly', async () => {
    const stored = entries();
    for (const entry of stored) {
      await rows(
        `INSERT INTO "sessionMessages" ("sessionId", "uuid", "type", "payload", "createdAt")
         VALUES ($1, $2, $3, $4::jsonb, now())`,
        [sessionId, entry.uuid ?? null, entry.type, JSON.stringify(entry)],
      );
    }
    const before = await rows(
      `SELECT "id", "payload"::text AS "text" FROM "sessionMessages" ORDER BY "id"`,
    );
    expect(before).toHaveLength(stored.length);

    await run(TARGET, 'up');
    expect(await payloadType()).toBe('json');
    // an old row keeps the text jsonb gave it, so later resumes send it the same way every time
    expect(
      await rows(`SELECT "id", "payload"::text AS "text" FROM "sessionMessages" ORDER BY "id"`),
    ).toEqual(before);
    await run(TARGET, 'up');
    expect(await payloadType()).toBe('json');

    await run(TARGET, 'down');
    expect(await payloadType()).toBe('jsonb');
    expect(
      await rows(`SELECT "id", "payload"::text AS "text" FROM "sessionMessages" ORDER BY "id"`),
    ).toEqual(before);
    await run(TARGET, 'down');

    await run(TARGET, 'up');
    expect(await payloadType()).toBe('json');
    await rows(`DELETE FROM "sessionMessages"`);
  });
});

describe('the session store on the migrated column', () => {
  // High tier, the bug that shipped. Bug caught: a transcript entry handed back on resume with
  // its keys in another order than the CLI wrote them (a tool call's input above all), which
  // changes the prompt the model reads and misses the prompt cache from that entry on.
  test('hands every entry back byte for byte as it was appended', async () => {
    for (const name of await migrations.listMigrations()) {
      if (Number.parseInt(name, 10) > Number.parseInt(TARGET, 10)) await run(name, 'up');
    }
    const { sessionStore } = await import('../modules/claude/sessionStore');
    const appended = entries();
    await sessionStore.append({ projectKey: 'unused', sessionId }, appended);

    const loaded = await sessionStore.load({ projectKey: 'unused', sessionId });
    expect(loaded?.map((entry) => JSON.stringify(entry))).toEqual(
      appended.map((entry) => JSON.stringify(entry)),
    );
    // and the database holds the text as written, not a re-serialised form
    expect(
      (await rows(`SELECT "payload"::text AS "text" FROM "sessionMessages" ORDER BY "id"`)).map(
        (row: { text: string }) => row.text,
      ),
    ).toEqual(appended.map((entry) => JSON.stringify(entry)));
  });
});
