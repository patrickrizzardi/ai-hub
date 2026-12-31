import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;
const world = { user: 0, session: '', agent: 0 };

beforeAll(async () => {
  h = await startHarness();
  world.user = await h.newUser();
  world.agent = await h.newAgent(world.user, { name: 'Builder' });
  const { default: Session } = await import('../database/models/Session');
  world.session = crypto.randomUUID();
  await Session.create({
    id: world.session,
    accountId: await h.newAccount(world.user),
    userId: world.user,
    agentId: world.agent,
  });
});

afterAll(async () => {
  await h.stop();
});

const cardOf = async (
  status: 'inProgress' | 'needsReview' | 'done',
  verdicts: Array<'pass' | 'fail' | 'none' | null> | null,
): Promise<number> => {
  const { default: Task } = await import('../database/models/Task');
  const { default: TaskVerification } = await import('../database/models/TaskVerification');
  const session = crypto.randomUUID();
  const { default: Session } = await import('../database/models/Session');
  await Session.create({
    id: session,
    accountId: await h.newAccount(world.user),
    userId: world.user,
    agentId: world.agent,
  });
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  const card = await Task.create({
    userId: world.user,
    title: 'Card',
    status,
    ...(status === 'inProgress' ? { acceptedSessionId: session } : {}),
  });
  await TaskEvent.create({
    taskId: card.id,
    userId: world.user,
    toStatus: status,
    actorKind: 'agent',
    actorAgentId: world.agent,
    actorSessionId: session,
  });
  for (const verdict of verdicts ?? []) {
    await TaskVerification.create({
      userId: world.user,
      taskId: card.id,
      round: 1,
      agentId: world.agent,
      lens: 'code',
      sessionId: crypto.randomUUID(),
      verdict,
    });
  }
  return card.id;
};

const warningOf = async (taskId: number): Promise<string | null> => {
  const { driveCardWarning } = await import('../modules/sessions/driveCard');
  const { default: TaskEvent } = await import('../database/models/TaskEvent');
  const event = await TaskEvent.findOne({ where: { taskId } });
  return driveCardWarning(world.user, event?.actorSessionId ?? '');
};

describe('the warning a drive gives while its session card is not verified', () => {
  test.each([
    ['still in progress with no round', 'inProgress', null, true],
    ['a round still running', 'needsReview', [null, 'pass'], true],
    ['a failed verifier', 'needsReview', ['pass', 'fail'], true],
    ['a verifier that ended with no verdict', 'needsReview', ['none'], true],
    ['every verifier passed', 'done', ['pass', 'pass'], false],
    ['finished with no verifiers to pass', 'needsReview', null, false],
  ] as const)(
    'Medium: %s (bug: a builder drives before the fixes its verifiers ask for, so the drive is made twice)',
    async (_name, status, verdicts, warns) => {
      const warning = await warningOf(
        await cardOf(status, verdicts === null ? null : [...verdicts]),
      );
      expect(warning !== null).toBe(warns);
    },
  );

  test('Medium: a session holding no card is not warned', async () => {
    const { driveCardWarning } = await import('../modules/sessions/driveCard');
    expect(await driveCardWarning(world.user, crypto.randomUUID())).toBeNull();
  });
});
