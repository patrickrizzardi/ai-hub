import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ClientMessageSchema } from '../../shared/validation/Socket';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The Send button of an artifact sends its marks with no message of its own: untrusted input at
 * the socket.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const sessionId = crypto.randomUUID();
const artifactId = crypto.randomUUID();

describe('a send with no text', () => {
  test.each([
    ['names an artifact', { sessionId, text: '', artifactId }, true],
    ['names no artifact', { sessionId, text: '' }, false],
  ])(
    'High: the schema %s: accepted is %p (bug: an empty-text send naming an artifact refused by the schema, so the button could never send)',
    (_name, frame, accepted) => {
      expect(v.safeParse(ClientMessageSchema, { type: 'send', ...frame }).success).toBe(accepted);
    },
  );

  test('High: with no new, changed or deleted mark it is refused as nothing new, and nothing is sent (bug: an empty-text send with nothing new reaching the agent as an empty message instead of being refused)', async () => {
    const { createArtifact } = await import('../modules/artifacts/artifacts');
    const { default: Session } = await import('../database/models/Session');
    const userId = await h.newUser();
    const made = await createArtifact(
      { userId, sessionId: null, agentId: null },
      {
        title: 'Pause all',
        projectId: null,
        frames: [{ label: 'A', kind: 'html', content: '<h1>A</h1>' }],
      },
    );
    if (!made.ok) throw made.error;
    const id = crypto.randomUUID();
    await Session.create({ id, accountId: await h.newAccount(userId), userId });
    const socket = h.connect(userId);
    await socket.opened;
    try {
      socket.send({ type: 'send', sessionId: id, text: '', artifactId: made.value.artifact.id });
      const refused = await socket.next((message) => message.type === 'error');
      expect(refused.message).toBe('Nothing new to send');
      expect(socket.received.some((message) => message.type === 'sent')).toBe(false);
    } finally {
      await socket.close();
    }
  });
});
