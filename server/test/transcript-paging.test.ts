import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { Transcript } from '../../shared/validation/Transcript';

/*
 * What a transcript page reads (sessions/transcript.ts, transcriptNumbering.ts). High tier (data
 * integrity: the numbering the client resumes from). Run with the compose stack up: see harness.ts.
 */

let harness: Harness;
let userId: number;

beforeAll(async () => {
  harness = await startHarness();
  userId = await harness.newUser();
});

afterAll(async () => {
  await harness.stop();
});

const at = (second: number): string => new Date(Date.UTC(2026, 11, 1, 6, 0, second)).toISOString();

const block = {
  thinking: (thinking: string) => ({ type: 'thinking', thinking, signature: 'sig' }),
  text: (text: string) => ({ type: 'text', text }),
  call: (id: string, name: string, input: Record<string, unknown> = {}) => ({
    type: 'tool_use',
    id,
    name,
    input,
  }),
  result: (id: string, content: string) => ({ type: 'tool_result', tool_use_id: id, content }),
};

let second = 0;
const entry = (
  type: 'user' | 'assistant',
  content: unknown,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => {
  second += 1;
  return {
    type,
    uuid: crypto.randomUUID(),
    timestamp: at(second),
    message: { role: type, content },
    ...extra,
  };
};

const FIXTURE_ENTRY_COUNTS = {
  version: 1,
  counts: [1, 3, 1, 0, 0, 0, 0, 1, 0, 1, 2, 1, 2, 1, 1, 1],
};

const fixtureEntries = (sessionId: string): Array<Record<string, unknown>> => [
  { type: 'custom-title', customTitle: 'Work', sessionId },
  entry('user', 'hello'),
  entry('assistant', [
    block.thinking('think first'),
    block.text('Listing.'),
    block.call('t1', 'Bash', { command: 'ls' }),
  ]),
  entry('user', [block.result('t1', 'a file listing')]),
  entry('assistant', [block.thinking(''), block.text('   ')]),
  entry('user', 'a caveat the CLI wrote', { isMeta: true }),
  entry('user', 'a subagent line', { isSidechain: true }),
  entry('user', '[Request interrupted by user]'),
  {
    type: 'attachment',
    uuid: crypto.randomUUID(),
    timestamp: at(20),
    attachment: {
      type: 'queued_command',
      commandMode: 'prompt',
      prompt: 'also add logout',
      source_uuid: crypto.randomUUID(),
    },
  },
  { type: 'attachment', uuid: crypto.randomUUID(), attachment: { type: 'environment' } },
  entry('assistant', [block.call('s1', 'mcp__hub__share_image')]),
  entry('user', [block.result('s1', 'shared')], {
    mcpMeta: { _meta: { 'hub/imageId': crypto.randomUUID() } },
  }),
  entry('assistant', [block.call('f1', 'mcp__hub__share_file')]),
  entry('user', [block.result('f1', 'shared')], {
    mcpMeta: { _meta: { 'hub/fileId': crypto.randomUUID() } },
  }),
  entry('user', [block.text('first'), block.text('second')]),
  entry('user', [block.result('orphan', 'a result whose call was never stored')]),
  entry('assistant', [block.text('one'), block.text('two')]),
];

const newSessionWith = async (entries: (sessionId: string) => Array<Record<string, unknown>>) => {
  const { default: Session } = await import('../database/models/Session');
  const { sessionStore } = await import('../modules/claude/sessionStore');
  const sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId: await harness.newAccount(userId), userId });
  const append = async (more: Array<Record<string, unknown>>): Promise<void> => {
    await sessionStore.append(
      { projectKey: 'unused', sessionId },
      more as Parameters<typeof sessionStore.append>[1],
    );
  };
  await append(entries(sessionId));
  return { sessionId, append };
};

const readPages = async (sessionId: string, limit: number) => {
  const { findTranscript } = await import('../modules/sessions/transcript');
  const messages: Transcript['messages'] = [];
  let total = Number.POSITIVE_INFINITY;
  for (let after = -1; after < total - 1; after += limit) {
    const page = await findTranscript(userId, sessionId, {
      limit: String(limit),
      ...(after < 0 ? {} : { after: String(after) }),
    });
    total = page.total;
    messages.push(...page.messages);
  }
  return { messages, total };
};

describe('a session transcript read page by page', () => {
  test('High: a page that numbers differently from the whole read, so a client resuming at an index shows the wrong entries', async () => {
    const { sessionId, append } = await newSessionWith(fixtureEntries);
    const whole = await readPages(sessionId, 1000);
    expect(whole.total).toBe(FIXTURE_ENTRY_COUNTS.counts.reduce((sum, count) => sum + count, 0));
    for (const limit of [1, 2, 3, 5]) {
      expect(await readPages(sessionId, limit)).toEqual(whole);
    }

    const { findTranscript } = await import('../modules/sessions/transcript');
    const middle = await findTranscript(userId, sessionId, { limit: '3', after: '4' });
    expect(middle.messages).toEqual(whole.messages.slice(5, 8));
    expect(middle.total).toBe(whole.total);

    await append([entry('user', 'a later message'), entry('assistant', [block.text('later')])]);
    const grown = await readPages(sessionId, 4);
    expect(grown.messages.slice(0, whole.messages.length)).toEqual(whole.messages);
    expect(grown.total).toBe(whole.total + 2);
    expect(grown.messages.slice(-2).map((message) => message.index)).toEqual([
      whole.total,
      whole.total + 1,
    ]);
  });

  test('High: a result on a later page than its call loses the call, and with it its duration and its cut', async () => {
    const { sessionId } = await newSessionWith(fixtureEntries);
    const { findTranscript } = await import('../modules/sessions/transcript');
    const resultIndex = (await readPages(sessionId, 1000)).messages.findIndex(
      (message) => message.type === 'toolResult',
    );
    const alone = await findTranscript(userId, sessionId, {
      limit: '1',
      after: String(resultIndex - 1),
    });
    expect(alone.messages[0]).toMatchObject({ type: 'toolResult', id: 't1', durationMs: 1000 });
  });

  test('High: rows counted under another version, or counted wrongly, are recounted by the next read', async () => {
    const { sessionId } = await newSessionWith(fixtureEntries);
    const before = await readPages(sessionId, 4);
    const { sequelize } = await import('../database/models');
    await sequelize.query(
      `UPDATE "sessionMessages" SET "entryCountVersion" = 0, "entryCount" = 99 WHERE "sessionId" = $1`,
      { bind: [sessionId] },
    );
    expect(await readPages(sessionId, 4)).toEqual(before);
  });

  test('High: the entry rules changing without a version bump leaves every stored count in use', async () => {
    const { sessionId } = await newSessionWith(fixtureEntries);
    const { ENTRY_NUMBERING_VERSION } = await import('../modules/sessions/transcriptNumbering');
    const { sequelize } = await import('../database/models');
    const { QueryTypes } = await import('sequelize');
    await readPages(sessionId, 1000);
    const rows = await sequelize.query<{ entryCount: number }>(
      `SELECT "entryCount" FROM "sessionMessages"
        WHERE "sessionId" = $1 AND "subpath" = '' AND "type" IN ('user', 'assistant', 'attachment')
        ORDER BY "id"`,
      { bind: [sessionId], type: QueryTypes.SELECT },
    );
    const counts = rows.map((row) => row.entryCount);
    if (
      ENTRY_NUMBERING_VERSION !== FIXTURE_ENTRY_COUNTS.version ||
      JSON.stringify(counts) !== JSON.stringify(FIXTURE_ENTRY_COUNTS.counts)
    ) {
      throw new Error(
        `The entries a row yields changed (counts ${JSON.stringify(counts)}, version ${ENTRY_NUMBERING_VERSION}). ` +
          'If that is on purpose, bump ENTRY_NUMBERING_VERSION in transcriptNumbering.ts so every stored count is recounted, then set FIXTURE_ENTRY_COUNTS here to the new version and counts. ' +
          'Never change the counts without the bump: stored counts of the old rules would keep numbering transcripts.',
      );
    }
  });

  test("Medium: a reply the CLI wrote itself ('<synthetic>' model) read as the model's, so the page cannot grey it", async () => {
    const written = (model: string, text: string): Record<string, unknown> =>
      entry('assistant', [block.text(text)], {
        message: { role: 'assistant', model, content: [block.text(text)] },
      });
    const { sessionId } = await newSessionWith(() => [
      entry('user', 'hello'),
      written('<synthetic>', 'No response requested.'),
      written('claude-sonnet-5-5', 'A real answer.'),
    ]);
    const { messages } = await readPages(sessionId, 1000);
    expect(
      messages.map((message) => [
        message.type === 'message' && message.text,
        'synthetic' in message && message.synthetic,
      ]),
    ).toEqual([
      ['hello', false],
      ['No response requested.', true],
      ['A real answer.', false],
    ]);
  });
});
