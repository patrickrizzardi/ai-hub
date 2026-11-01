import { expect } from 'bun:test';
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 32 (sessionMessages.payload becomes `json`), over a stored transcript; then the session
 * store's round trip on the migrated column, once every migration is up.
 *
 * The round trip is the bug that shipped: with `jsonb` a stored tool call came back with its
 * input's keys reordered, the CLI sent it to the model that way on resume, and the prompt cache
 * missed from there on.
 */

const MIGRATION = '32-session-message-json';

const fixture = { userId: 0, accountId: 0, sessionId: '' };
let before: Array<unknown> = [];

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

const payloadType = async (q: Queries): Promise<unknown> =>
  (
    await q.one(
      `SELECT "data_type" FROM "information_schema"."columns"
       WHERE "table_name" = 'sessionMessages' AND "column_name" = 'payload'`,
    )
  )['data_type'];

const storedTexts = async (q: Queries, sessionId: string): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "id", "payload"::text AS "text" FROM "sessionMessages" WHERE "sessionId" = $1 ORDER BY "id"`,
    [sessionId],
  );

const step: Step = {
  // jsonb to json, so a payload keeps its key order; every stored value casts to the same text.
  declares: {
    columns: { 'sessionMessages.payload': 'json keeps the key order the CLI wrote' },
  },
  seed: async (db) => {
    fixture.userId = await newUser(db, 'm');
    fixture.accountId = await newAccount(db, fixture.userId);
    fixture.sessionId = await newSession(db, fixture);
    const stored = entries();
    for (const entry of stored) {
      await db.rows(
        `INSERT INTO "sessionMessages" ("sessionId", "uuid", "type", "payload", "createdAt")
         VALUES ($1, $2, $3, $4::jsonb, now())`,
        [fixture.sessionId, entry.uuid ?? null, entry.type, JSON.stringify(entry)],
      );
    }
    before = await storedTexts(db, fixture.sessionId);
    expect(before).toHaveLength(stored.length);
  },

  // Bug caught: a stored entry changed or lost by the type change, or an up that fails on a column
  // already of its type (a rerun).
  afterUp: async (db) => {
    expect(await payloadType(db)).toBe('json');
    // an old row keeps the text jsonb gave it, so later resumes send it the same way every time
    expect(await storedTexts(db, fixture.sessionId)).toEqual(before);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(await payloadType(q)).toBe('json');
    });
  },

  // The bug that shipped. Bug caught: a transcript entry handed back on resume with its keys in
  // another order than the CLI wrote them (a tool call's input above all), which changes the prompt
  // the model reads and misses the prompt cache from that entry on.
  atLatest: async (db) => {
    const { sessionStore } = await import('../../modules/claude/sessionStore');
    const sessionId = await newSession(db, fixture);
    const appended = entries();
    await sessionStore.append({ projectKey: 'unused', sessionId }, appended);
    const loaded = await sessionStore.load({ projectKey: 'unused', sessionId });
    const asWritten = appended.map((entry) => JSON.stringify(entry));
    expect(loaded?.map((entry) => JSON.stringify(entry))).toEqual(asWritten);
    // and the database holds the text as written, not a re-serialised form
    expect(
      (await storedTexts(db, sessionId)).map((row) => (row as { text: unknown }).text),
    ).toEqual(asWritten);
  },

  // Bug caught: a stored entry changed or lost by the type change back, a down that leaves `json`,
  // or a down that fails on a column already `jsonb` (a rerun).
  afterDown: async (db) => {
    expect(await payloadType(db)).toBe('jsonb');
    expect(await storedTexts(db, fixture.sessionId)).toEqual(before);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'down');
      expect(await payloadType(q)).toBe('jsonb');
    });
  },
};

export default step;
