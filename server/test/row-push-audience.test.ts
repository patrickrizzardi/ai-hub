import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { RowUpdatedMessage } from '../../shared/validation/RowUpdated';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The "no client, no read" check of the pushed rows (modules/library/rowUpdated.ts hasListener):
 * pushAgents (modules/library/agentStatus.ts) and the session push behind publishSessionUpdated
 * (modules/sessions/sessions.ts pushView) read the database to build a row, so with no client
 * connected for the owner they must read nothing. Medium tier (a contract between the push
 * callers and the transport), against the real database; the one thing replaced is the transport's
 * audience, set through setRowUpdatePublisher.
 */

let h: Harness;
let userId: number;
let agentId: number;
let sessionId: string;
let audience = false;
let published: Array<RowUpdatedMessage> = [];
let onPublished: () => void = () => undefined;

beforeAll(async () => {
  h = await startHarness();
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  setRowUpdatePublisher(
    (_user, message) => {
      if (message.type !== 'rowUpdated') return;
      published.push(message);
      onPublished();
    },
    () => audience,
  );
  userId = await h.newUser();
  const accountId = await h.newAccount(userId);
  const { default: Agent } = await import('../database/models/Agent');
  const { default: Session } = await import('../database/models/Session');
  agentId = (
    await Agent.create({
      userId,
      name: 'Pushed',
      definition: 'Pushed',
      defaultModel: 'haiku',
      defaultEffort: 'low',
    })
  ).id;
  sessionId = crypto.randomUUID();
  await Session.create({ id: sessionId, accountId, userId, agentId });
});

afterAll(async () => {
  const { setRowUpdatePublisher } = await import('../modules/library/rowUpdated');
  // back to the module's own defaults: nothing published, nobody listening
  setRowUpdatePublisher(
    () => undefined,
    () => false,
  );
  await h.stop();
});

describe('a pushed row with no client connected', () => {
  // Bug caught: pushAgents or pushView dropping the hasListener check, so every agent save and
  // every session change reads the database to build a row nobody receives. The control with a
  // client connected shows the same call does read and publish, so the spies can see a read.
  test('pushAgents and the session push read nothing; with a client they read and publish', async () => {
    const { default: Agent } = await import('../database/models/Agent');
    const { default: Session } = await import('../database/models/Session');
    const { pushAgents } = await import('../modules/library/agentStatus');
    const { publishSessionUpdated } = await import('../modules/sessions/sessions');
    const agentReads = spyOn(Agent, 'findAll');
    const sessionReads = spyOn(Session, 'findOne');

    audience = false;
    published = [];
    await pushAgents(userId, [agentId]);
    publishSessionUpdated(userId, sessionId);
    // the session push runs detached; give it the turns it would need to read and publish
    await Bun.sleep(50);
    expect({
      agentReads: agentReads.mock.calls.length,
      sessionReads: sessionReads.mock.calls.length,
      published: published.length,
    }).toEqual({ agentReads: 0, sessionReads: 0, published: 0 });

    audience = true;
    const sessionPublished = Promise.withResolvers<void>();
    onPublished = () => {
      if (published.some(({ kind }) => kind === 'session')) sessionPublished.resolve();
    };
    await pushAgents(userId, [agentId]);
    publishSessionUpdated(userId, sessionId);
    await sessionPublished.promise;
    onPublished = () => undefined;
    expect(agentReads.mock.calls.length).toBeGreaterThan(0);
    expect(sessionReads.mock.calls.length).toBeGreaterThan(0);
    expect(published.map(({ kind }) => kind).sort()).toEqual(['agent', 'session']);
    agentReads.mockRestore();
    sessionReads.mockRestore();
  });
});
