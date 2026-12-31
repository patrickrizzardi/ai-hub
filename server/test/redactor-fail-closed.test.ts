import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The redactor fails closed (secrets/store.ts redactionEntries, secrets/userRedactor.ts). All
 * callers reach the secret through the one load, so the load refusing is shown at the load and at
 * the two callers that differ in how they report it (a thrown error, a returned one). Run with the
 * compose stack up: see harness.ts.
 */

const VALUE = `sk-live-${crypto.randomUUID()}`;

let harness: Harness;
let consoleError: ReturnType<typeof spyOn>;

beforeAll(async () => {
  harness = await startHarness();
  consoleError = spyOn(console, 'error').mockImplementation(() => undefined);
});

afterAll(async () => {
  consoleError.mockRestore();
  await harness.stop();
});

// A user with one healthy secret and one whose nonce is damaged, so it will not open.
const userWithUnreadableSecret = async (): Promise<{ user: number; brokenId: number }> => {
  const { default: Secret } = await import('../database/models/Secret');
  const { createSecret } = await import('../modules/secrets/store');
  const user = await harness.newUser();
  const projectId = await harness.newProject(user, 'P');
  await createSecret(user, {
    kind: 'project',
    projectId,
    envName: 'HEALTHY_KEY',
    name: 'Healthy key',
    value: 'healthy-value-0123',
  });
  const broken = await createSecret(user, {
    kind: 'project',
    projectId,
    envName: 'BROKEN_KEY',
    name: 'Broken key',
    value: VALUE,
  });
  await Secret.update({ nonce: Buffer.alloc(12) }, { where: { id: broken.id } });
  return { user, brokenId: broken.id };
};

describe('a stored secret that will not open', () => {
  test('High: fails the redactor load, naming the secret and never its value (bug: a stored secret that will not open (sealed with a key this hub does not hold, or damaged) skipped by the scrubbing pass, so its value passed unscrubbed through every caller of the redactor load: transcripts, the host command log, logs, tool outputs and titles)', async () => {
    const { loadRedaction, loadRedactor } = await import('../modules/secrets/userRedactor');
    const { user } = await userWithUnreadableSecret();
    for (const load of [loadRedaction, loadRedactor]) {
      const refused = await load(user).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(Error);
      expect((refused as Error).message).toContain('BROKEN_KEY');
      expect((refused as Error).message).not.toContain(VALUE);
    }
  });

  test('High: refuses a transcript read and the host command log, and leaves other users alone (bug: a stored secret that will not open (sealed with a key this hub does not hold, or damaged) skipped by the scrubbing pass, so its value passed unscrubbed through every caller of the redactor load: transcripts, the host command log, logs, tool outputs and titles)', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { findTranscript } = await import('../modules/sessions/transcript');
    const { beginCommand } = await import('../modules/hostAccess/audit');
    const { loadRedactor } = await import('../modules/secrets/userRedactor');
    const { user } = await userWithUnreadableSecret();
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: await harness.newAccount(user),
      userId: user,
    });

    const transcript = await findTranscript(user, sessionId, {}).catch((error: unknown) => error);
    expect(transcript).toBeInstanceOf(Error);
    expect((transcript as Error).message).toContain('BROKEN_KEY');

    const input = {
      sessionId: null,
      agentId: null,
      level: 'admin' as const,
      serverId: null,
      grantId: null,
      probe: null,
      command: `echo ${VALUE}`,
      reason: 'checking load',
      detached: false,
    };
    const bystander = await harness.newUser();
    // the same input is accepted for a user whose secrets all open, so the refusal is the redactor's
    expect((await beginCommand({ ...input, userId: bystander })).ok).toBe(true);
    const logged = await beginCommand({ ...input, userId: user });
    expect(logged.ok).toBe(false);

    expect((await loadRedactor(bystander)).text(VALUE)).toBe(VALUE);
  });
});
