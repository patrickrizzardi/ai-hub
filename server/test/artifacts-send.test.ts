import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The owner's chat send that carries an artifact (modules/artifacts/send.ts withArtifactMarks) on a
 * real database. High tier: it moves marks between unsent and sent. Bug caught: marks not grouped
 * by frame label, a mark leaving the version it was drawn on after a frame update, a mark sent
 * twice, marks lost when the message is refused, another user's marks taken.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const shape = { type: 'pin', points: [{ x: 5, y: 6 }] };

// A real sessions row owned by the user: artifactMarks.sentSessionId has a composite foreign key to it
const newSession = async (userId: number): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({ id, accountId: await h.newAccount(userId), userId });
  return id;
};

const setup = async () => {
  const { createArtifact, updateArtifact } = await import('../modules/artifacts/artifacts');
  const { createMark } = await import('../modules/artifacts/marks');
  const { withArtifactMarks } = await import('../modules/artifacts/send');
  const userId = await h.newUser();
  const actor = { userId, sessionId: null, agentId: null };
  const made = await createArtifact(actor, {
    title: 'Pause all',
    projectId: null,
    frames: ['A: top bar', 'B: sidebar', 'C: footer'].map((label) => ({
      label,
      kind: 'html' as const,
      content: `<h1>${label}</h1>`,
    })),
  });
  if (!made.ok) throw made.error;
  const [first, second] = made.value.frames;
  const mark = async (frameId: string | undefined, version: number, comment: string) => {
    const marked = await createMark(userId, made.value.artifact.id, {
      version,
      frameId,
      shape,
      comment,
    });
    if (!marked.ok) throw marked.error;
    return marked.value;
  };
  return {
    userId,
    id: made.value.artifact.id,
    first,
    second,
    mark,
    send: withArtifactMarks,
    newSession: async () => newSession(userId),
    update: async (changes: unknown) => updateArtifact(actor, made.value.artifact.id, changes),
  };
};

describe('withArtifactMarks', () => {
  test('attaches the unsent marks grouped by frame label, once', async () => {
    const world = await setup();
    await world.mark(world.second?.id, 1, 'wider');
    await world.mark(world.first?.id, 1, 'smaller');
    const sent = await world.send(world.userId, world.id, await world.newSession(), 'Please fix');
    expect(sent.text.startsWith('Please fix\n\n[Artifact marks: "Pause all"')).toBe(true);
    // canvas order: frame A's group before frame B's, whatever the marking order
    const labelA = sent.text.indexOf('"A: top bar"');
    const labelB = sent.text.indexOf('"B: sidebar"');
    expect(labelA).toBeGreaterThan(0);
    expect(labelB).toBeGreaterThan(labelA);
    expect(sent.text).toContain('Comment: smaller');
    expect(sent.text).not.toContain('"C: footer"');
    const again = await world.send(
      world.userId,
      world.id,
      await world.newSession(),
      'Anything else',
    );
    expect(again.text).toBe('Anything else');
  });

  test('a frame update keeps old marks on their version, and the label shown is the marked one', async () => {
    const world = await setup();
    const old = await world.mark(world.first?.id, 1, 'old note');
    const updated = await world.update({
      update: [{ frame: world.first?.id, label: 'A: renamed', content: '<h1>new</h1>' }],
    });
    expect(updated.ok).toBe(true);
    await world.mark(world.first?.id, 2, 'new note');
    expect(old.version).toBe(1);
    const sent = await world.send(world.userId, world.id, await world.newSession(), '');
    expect(sent.text).toContain('latest version 2');
    expect(sent.text).toContain('"A: renamed"');
    expect(sent.text).toContain('on version 1');
    expect(sent.text).toContain('on version 2');
    expect(sent.text.startsWith('[Artifact marks')).toBe(true);
  });

  test('giveBack returns the marks to the next send, and another user gets nothing', async () => {
    const world = await setup();
    await world.mark(world.first?.id, 1, 'keep me');
    const sessionId = await world.newSession();
    const refused = await world.send(world.userId, world.id, sessionId, 'x');
    expect(refused.text).toContain('keep me');
    await refused.giveBack();
    const retried = await world.send(world.userId, world.id, await world.newSession(), 'x');
    expect(retried.text).toContain('keep me');
    const stranger = await h.newUser();
    await expect(world.send(stranger, world.id, await newSession(stranger), 'x')).rejects.toThrow();
  });
});

describe('withArtifactMarks deltas', () => {
  const afterFirstSend = async () => {
    const world = await setup();
    const marked = await world.mark(world.first?.id, 1, 'bigger');
    const kept = await world.mark(world.first?.id, 1, 'untouched');
    const first = await world.send(world.userId, world.id, await world.newSession(), 'one');
    await first.assignTo(await world.newSession());
    return { world, marked, kept };
  };

  test('a changed mark goes as CHANGED with was and now, an untouched one is not repeated', async () => {
    const { world, marked } = await afterFirstSend();
    const { editMark } = await import('../modules/artifacts/markEdits');
    const edited = await editMark(world.userId, world.id, marked.id, { comment: 'smaller' });
    expect(edited.ok).toBe(true);
    const sent = await world.send(world.userId, world.id, await world.newSession(), 'two');
    expect(sent.text).toContain('CHANGED Mark 1');
    expect(sent.text).toContain('Comment was: bigger');
    expect(sent.text).toContain('Comment now: smaller');
    expect(sent.text).not.toContain('untouched');
  });

  test('an edit back to the sent text sends nothing', async () => {
    const { world, marked } = await afterFirstSend();
    const { editMark } = await import('../modules/artifacts/markEdits');
    await editMark(world.userId, world.id, marked.id, { comment: 'smaller' });
    await editMark(world.userId, world.id, marked.id, { comment: 'bigger' });
    const sent = await world.send(world.userId, world.id, await world.newSession(), 'two');
    expect(sent.text).toBe('two');
  });

  test('a deleted mark goes once as DELETED with the old text and Drop it, a never-sent one never', async () => {
    const { world, marked } = await afterFirstSend();
    const { deleteMark } = await import('../modules/artifacts/markEdits');
    const neverSent = await world.mark(world.first?.id, 1, 'drawn and dropped');
    await deleteMark(world.userId, world.id, marked.id);
    await deleteMark(world.userId, world.id, neverSent.id);
    const sent = await world.send(world.userId, world.id, await world.newSession(), 'two');
    expect(sent.text).toContain('DELETED Mark 1');
    expect(sent.text).toContain('Comment was: bigger');
    expect(sent.text).toContain('Drop it.');
    expect(sent.text).not.toContain('drawn and dropped');
    const again = await world.send(world.userId, world.id, await world.newSession(), 'three');
    expect(again.text).toBe('three');
  });

  test('giveBack restores the change to be sent with the next message', async () => {
    const { world, marked } = await afterFirstSend();
    const { editMark } = await import('../modules/artifacts/markEdits');
    await editMark(world.userId, world.id, marked.id, { comment: 'smaller' });
    const refused = await world.send(world.userId, world.id, await world.newSession(), 'two');
    expect(refused.text).toContain('CHANGED Mark 1');
    await refused.giveBack();
    const retried = await world.send(world.userId, world.id, await world.newSession(), 'two');
    expect(retried.text).toContain('Comment was: bigger');
    expect(retried.text).toContain('Comment now: smaller');
  });
});
