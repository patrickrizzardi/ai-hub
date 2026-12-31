import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The update operation's rules (modules/artifacts/artifacts.ts updateArtifact) on a real database.
 * This is what versions, frames and marks stand on.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const html = (name: string): string => `<h1>${name}</h1>`;

const setup = async (frameLabels: Array<string>) => {
  const { createArtifact, getArtifact, updateArtifact } =
    await import('../modules/artifacts/artifacts');
  const userId = await h.newUser();
  const actor = { userId, sessionId: null, agentId: null };
  const made = await createArtifact(actor, {
    title: 'Original',
    projectId: null,
    frames: frameLabels.map((label) => ({ label, kind: 'html' as const, content: html(label) })),
  });
  if (!made.ok) throw made.error;
  const { id } = made.value.artifact;
  const update = async (changes: unknown) => updateArtifact(actor, id, changes);
  const read = async (version?: number) => {
    const detail = await getArtifact(
      userId,
      id,
      version === undefined ? {} : { version: String(version) },
    );
    if (!detail.ok) throw detail.error;
    return detail.value;
  };
  return { id, userId, frames: made.value.frames, update, read };
};

describe('updateArtifact', () => {
  test('High: one call that adds, updates and removes makes exactly one version (bug: a call that makes zero or two versions)', async () => {
    const { frames, update, read } = await setup(['A', 'B', 'C']);
    const [a, b] = frames;
    const result = await update({
      remove: [b?.id],
      update: [{ frame: a?.id, content: html('A2') }],
      add: [{ label: 'D', kind: 'markdown', content: '# D' }],
    });
    expect(result.ok).toBe(true);
    const detail = await read();
    expect(detail.latestVersion).toBe(2);
    expect(detail.versions.map((entry) => entry.version)).toEqual([1, 2]);
    expect(detail.frames.map((frame) => [frame.label, frame.content])).toEqual([
      ['A', html('A2')],
      ['C', html('C')],
      ['D', '# D'],
    ]);
  });

  test('High: a title alone makes no version (bug: a title that makes a version)', async () => {
    const { update, read } = await setup(['A', 'B']);
    expect((await update({ title: 'Renamed' })).ok).toBe(true);
    const detail = await read(1);
    expect(detail).toMatchObject({ title: 'Renamed', latestVersion: 1 });
    expect(detail.versions).toHaveLength(1);
  });

  test('High: a refused call changes nothing (bug: a refused call that leaves half its changes)', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a] = frames;
    const refused = await update({
      title: 'Never',
      update: [{ frame: a?.id, content: html('changed') }],
      add: [{ label: 'New', kind: 'html', content: html('new') }],
      remove: [crypto.randomUUID()],
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.kind).toBe('invalid');
    const detail = await read();
    expect(detail).toMatchObject({ title: 'Original', latestVersion: 1 });
    expect(detail.frames.map((frame) => [frame.label, frame.content])).toEqual([
      ['A', html('A')],
      ['B', html('B')],
    ]);
  });

  test('High: a call with nothing to change, or a frame updated twice, is refused (bug: one frame given two revisions in a version)', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a] = frames;
    expect((await update({})).ok).toBe(false);
    expect((await update({ update: [{ frame: a?.id }] })).ok).toBe(false);
    expect(
      (
        await update({
          update: [
            { frame: a?.id, label: 'One' },
            { frame: a?.id, label: 'Two' },
          ],
        })
      ).ok,
    ).toBe(false);
    expect((await read()).latestVersion).toBe(1);
  });

  test('High: the last frame cannot be removed, but all can be replaced in one call (bug: the last frame removed)', async () => {
    const { frames, update, read } = await setup(['Only']);
    const [only] = frames;
    const refused = await update({ remove: [only?.id] });
    expect(refused.ok).toBe(false);
    expect((await read()).frames).toHaveLength(1);
    expect((await read()).latestVersion).toBe(1);

    const replaced = await update({
      remove: [only?.id],
      add: [{ label: 'New', kind: 'html', content: html('New') }],
    });
    expect(replaced.ok).toBe(true);
    const detail = await read();
    expect(detail.latestVersion).toBe(2);
    expect(detail.frames.map((frame) => frame.label)).toEqual(['New']);
  });

  test('High: a removed frame cannot be updated, and a label-only update keeps the content (bug: a label-only update losing the content)', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a, b] = frames;
    expect((await update({ remove: [b?.id] })).ok).toBe(true);
    expect((await update({ update: [{ frame: b?.id, label: 'X' }] })).ok).toBe(false);
    expect((await update({ update: [{ frame: a?.id, label: 'A renamed' }] })).ok).toBe(true);
    const detail = await read();
    expect(detail.latestVersion).toBe(3);
    expect(detail.frames.map((frame) => [frame.label, frame.content])).toEqual([
      ['A renamed', html('A')],
    ]);
  });

  test('High: every version reads its own frames, labels and content (bug: a frame at version N read from the wrong revision)', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a, b] = frames;
    expect(
      (await update({ update: [{ frame: a?.id, label: 'A v2', content: html('A2') }] })).ok,
    ).toBe(true);
    expect((await update({ remove: [b?.id] })).ok).toBe(true);
    expect((await update({ add: [{ label: 'C', kind: 'html', content: html('C') }] })).ok).toBe(
      true,
    );
    const view = async (version: number): Promise<Array<[string, string]>> =>
      (await read(version)).frames.map((frame) => [frame.label, frame.content]);
    expect(await view(1)).toEqual([
      ['A', html('A')],
      ['B', html('B')],
    ]);
    expect(await view(2)).toEqual([
      ['A v2', html('A2')],
      ['B', html('B')],
    ]);
    expect(await view(3)).toEqual([['A v2', html('A2')]]);
    expect(await view(4)).toEqual([
      ['A v2', html('A2')],
      ['C', html('C')],
    ]);
    expect((await read(4)).frames.map((frame) => frame.position)).toEqual([0, 2]);
  });

  test('High: edits change part of a frame into a new version, with a label, and the rest is untouched', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a] = frames;
    const result = await update({
      update: [
        {
          frame: a?.id,
          label: 'A edited',
          edits: [
            { oldText: '<h1>', newText: '<h2>' },
            { oldText: '</h1>', newText: '</h2>' },
          ],
        },
      ],
    });
    expect(result.ok).toBe(true);
    const detail = await read();
    expect(detail.latestVersion).toBe(2);
    expect(detail.frames.map((frame) => [frame.label, frame.content])).toEqual([
      ['A edited', '<h2>A</h2>'],
      ['B', html('B')],
    ]);
    expect((await read(1)).frames[0]?.content).toBe(html('A'));
  });

  test('High: edits and content together are refused', async () => {
    const { frames, update, read } = await setup(['A']);
    const [a] = frames;
    const refused = await update({
      update: [{ frame: a?.id, content: html('X'), edits: [{ oldText: 'A', newText: 'B' }] }],
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.issues[0]?.path).toBe('update.0.edits');
    expect((await read()).latestVersion).toBe(1);
  });

  test.each([
    ['an empty oldText', [{ oldText: '', newText: 'x' }], 'update.0.edits.0.oldText'],
    ['an empty edit list', [], 'update.0.edits'],
    [
      'more than 50 edits',
      Array.from({ length: 51 }, () => ({ oldText: 'A', newText: 'A' })),
      'update.0.edits',
    ],
  ])(
    "High: %s is refused and makes no version (bug: an empty oldText reaching applyFrameEdits (its occurrence count never ends on ''), or an edit list outside 1 to 50, being accepted)",
    async (_name, edits, path) => {
      const { frames, update, read } = await setup(['A']);
      const refused = await update({ update: [{ frame: frames[0]?.id, edits }] });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.issues[0]?.path).toBe(path);
      expect((await read()).latestVersion).toBe(1);
    },
  );

  test('High: one bad edit in a multi-frame call changes nothing, and edits read the latest version (bug: a refused call that leaves half its changes)', async () => {
    const { frames, update, read } = await setup(['A', 'B']);
    const [a, b] = frames;
    expect((await update({ update: [{ frame: a?.id, content: '<p>latest</p>' }] })).ok).toBe(true);
    const refused = await update({
      title: 'Never',
      update: [
        { frame: a?.id, edits: [{ oldText: 'latest', newText: 'edited' }] },
        { frame: b?.id, edits: [{ oldText: 'missing', newText: 'x' }] },
      ],
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.issues[0]?.message).toContain(b?.id ?? 'missing frame');
    }
    const detail = await read();
    expect(detail).toMatchObject({ title: 'Original', latestVersion: 2 });
    expect(detail.frames[0]?.content).toBe('<p>latest</p>');
    expect(
      (
        await update({
          update: [{ frame: a?.id, edits: [{ oldText: 'latest', newText: 'edited' }] }],
        })
      ).ok,
    ).toBe(true);
    expect((await read()).frames[0]?.content).toBe('<p>edited</p>');
  });
});
