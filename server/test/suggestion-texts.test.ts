import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sequelize } from '../database/models';
import Session from '../database/models/Session';
import { noteSender, sessionStore } from '../modules/claude/sessionStore';
import { findTranscript } from '../modules/sessions/transcript';
import { suggestionMessage } from '../modules/sessions/hubMessageObserver';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * What an observer pane reads in one request instead of a transcript per target
 * (sessions/suggestionTexts.ts). Medium tier: an endpoint. Run with the compose stack up: see
 * harness.ts.
 */

let harness: Harness;
let userId: number;
let accountId: number;

beforeAll(async () => {
  harness = await startHarness();
  userId = await harness.newUser();
  accountId = await harness.newAccount(userId);
});

afterAll(async () => {
  await harness.stop();
});

const newSession = async (owner = userId): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId: owner === userId ? accountId : await harness.newAccount(owner),
    userId: owner,
  });
  return id;
};

const userEntry = (content: unknown): Record<string, unknown> => ({
  type: 'user',
  uuid: crypto.randomUUID(),
  timestamp: new Date().toISOString(),
  message: { role: 'user', content },
});

const queuedEntry = (prompt: string, sourceUuid: string): Record<string, unknown> => ({
  type: 'attachment',
  uuid: crypto.randomUUID(),
  timestamp: new Date().toISOString(),
  attachment: { type: 'queued_command', commandMode: 'prompt', prompt, source_uuid: sourceUuid },
});

const append = async (sessionId: string, entry: Record<string, unknown>): Promise<void> => {
  await sessionStore.append({ projectKey: 'unused', sessionId }, [entry] as Parameters<
    typeof sessionStore.append
  >[1]);
};

const suggest = async (
  targetId: string,
  observerId: string,
  text: string,
  midTurn = false,
): Promise<void> => {
  const messageId = crypto.randomUUID();
  noteSender(messageId, observerId);
  const wrapped = suggestionMessage({ name: 'Watcher', sessionId: observerId }, text);
  await append(
    targetId,
    midTurn ? queuedEntry(wrapped, messageId) : { ...userEntry(wrapped), uuid: messageId },
  );
};

const get = async (observerId: string, targets: Array<string>, as = userId) =>
  harness.api(
    as,
    'GET',
    `/api/v1/sessions/${observerId}/suggestion-texts?targets=${targets.join(',')}`,
  );

// What the observer pane derived before this endpoint (client suggestions.ts suggestionText): the
// words after the hub's first line of every transcript message the observer session sent.
const derivedByClient = async (targetId: string, observerId: string): Promise<Array<string>> => {
  const { messages } = await findTranscript(userId, targetId, { limit: '1000' });
  return messages.flatMap((entry) =>
    entry.type === 'message' &&
    entry.role === 'user' &&
    entry.from?.kind === 'session' &&
    entry.from.sessionId === observerId
      ? [entry.text.split('\n').slice(1).join('\n').trim()]
      : [],
  );
};

describe('GET /sessions/:id/suggestion-texts', () => {
  test('Medium: texts differ from what the client read out of the targets transcripts', async () => {
    const observer = await newSession();
    const otherObserver = await newSession();
    const target = await newSession();
    const untouched = await newSession();
    await append(target, userEntry('the owner typed this'));
    await suggest(target, observer, 'first line\n\nsecond paragraph  ');
    await suggest(target, otherObserver, 'from someone else');
    await append(target, userEntry([{ type: 'tool_result', tool_use_id: 'x', content: 'out' }]));
    await suggest(target, observer, 'folded in mid turn', true);
    await suggest(target, observer, 'third');
    const response = await get(observer, [target, untouched]);
    expect(response.status).toBe(200);
    const expected = await derivedByClient(target, observer);
    expect(expected).toEqual(['first line\n\nsecond paragraph', 'folded in mid turn', 'third']);
    expect(response.json).toEqual({ texts: { [target]: expected, [untouched]: [] } });
  });

  test('Medium: the SQL statements stay the same for 3 and for 30 targets', async () => {
    const observer = await newSession();
    const targets = await Promise.all(Array.from({ length: 30 }, async () => newSession()));
    for (const target of targets) await suggest(target, observer, `advice for ${target}`);
    const countedFor = async (some: Array<string>): Promise<number> => {
      const hookName = `count-${crypto.randomUUID()}`;
      let statements = 0;
      sequelize.addHook('afterQuery', hookName, () => {
        statements += 1;
      });
      try {
        const response = await get(observer, some);
        expect(response.status).toBe(200);
        expect(Object.keys(response.json.texts)).toHaveLength(some.length);
      } finally {
        sequelize.removeHook('afterQuery', hookName);
      }
      return statements;
    };
    await get(observer, []);
    const few = await countedFor(targets.slice(0, 3));
    const many = await countedFor(targets);
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });

  test('High: another user cannot read an observer session, nor a target they do not own', async () => {
    const observer = await newSession();
    const target = await newSession();
    await suggest(target, observer, 'private advice');
    const stranger = await harness.newUser();
    const strangersObserver = await newSession(stranger);
    expect((await get(observer, [target], stranger)).status).toBe(404);
    const mine = await get(strangersObserver, [target], stranger);
    expect(mine.status).toBe(200);
    expect(mine.json).toEqual({ texts: {} });
  });
});
