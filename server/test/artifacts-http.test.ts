import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The artifact flow through the real HTTP layer and a real database (transport/http/artifacts.ts,
 * modules/artifacts/). Medium tier: one flow test, since each step reads what the one before wrote.
 * Bug caught: a multi-frame artifact listed with the wrong frame count or read without its frames'
 * layout, a frame move that makes a version or reads as a move of nothing, a mark accepted on a
 * frame that is not the artifact's or did not exist at the mark's version, an archived artifact
 * shown in the list or refused by id, and another user's artifact readable.
 */

let h: Harness;
const api = '/api/v1';

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const shape = { type: 'pin', points: [{ x: 5, y: 6 }] };

describe('the artifact flow', () => {
  test('create, read, move a frame, mark it, and hide an archived artifact', async () => {
    const [{ createArtifact, updateArtifact }, { default: Artifact }] = await Promise.all([
      import('../modules/artifacts/artifacts'),
      import('../database/models/Artifact'),
    ]);
    const [owner, stranger] = await Promise.all([h.newUser(), h.newUser()]);
    const actor = { userId: owner, sessionId: null, agentId: null };
    const made = await createArtifact(actor, {
      title: 'Pause all',
      projectId: null,
      frames: [
        { label: 'A', kind: 'html', content: '<h1>A</h1>' },
        { label: 'B', kind: 'markdown', content: '# B', width: 600 },
        { label: 'C', kind: 'html', content: '<h1>C</h1>' },
      ],
    });
    if (!made.ok) throw made.error;
    const id = made.value.artifact.id;
    const [frameA, frameB, frameC] = made.value.frames.map((frame) => frame.id);

    // the list shows one entry with its frame count and kinds
    const list = await h.api(owner, 'GET', `${api}/artifacts`);
    expect(list.status).toBe(200);
    expect(list.json).toHaveLength(1);
    expect(list.json[0]).toMatchObject({
      id,
      frameCount: 3,
      kinds: ['html', 'markdown'],
      archivedAt: null,
    });

    // the detail has the frames laid out left to right, 80 px apart, at y 0
    const detail = await h.api(owner, 'GET', `${api}/artifacts/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.version).toBe(1);
    expect(detail.json.frames).toMatchObject([
      { id: frameA, label: 'A', kind: 'html', x: 0, y: 0, width: 1280, position: 0 },
      { id: frameB, label: 'B', kind: 'markdown', x: 1360, y: 0, width: 600, position: 1 },
      { id: frameC, label: 'C', kind: 'html', x: 2040, y: 0, width: 1280, position: 2 },
    ]);
    expect(detail.json.marks).toEqual([]);
    expect((await h.api(stranger, 'GET', `${api}/artifacts/${id}`)).status).toBe(404);

    // a frame move changes the layout and makes no version
    const moved = await h.api(owner, 'PATCH', `${api}/artifacts/${id}/frames/${frameB}`, {
      x: -50,
      width: 700,
    });
    expect(moved.status).toBe(200);
    expect(moved.json.latestVersion).toBe(1);
    expect(moved.json.versions).toHaveLength(1);
    expect(moved.json.frames[1]).toMatchObject({ id: frameB, x: -50, y: 0, width: 700 });
    expect(
      (await h.api(owner, 'PATCH', `${api}/artifacts/${id}/frames/${frameB}`, {})).status,
    ).toBe(400);
    expect(
      (await h.api(owner, 'PATCH', `${api}/artifacts/${id}/frames/${frameB}`, { width: 100 }))
        .status,
    ).toBe(400);
    expect(
      (
        await h.api(owner, 'PATCH', `${api}/artifacts/${id}/frames/${crypto.randomUUID()}`, {
          x: 1,
        })
      ).status,
    ).toBe(404);
    expect(
      (await h.api(stranger, 'PATCH', `${api}/artifacts/${id}/frames/${frameB}`, { x: 1 })).status,
    ).toBe(404);

    // a mark names a frame of the artifact that exists at its version
    const marked = await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
      version: 1,
      frameId: frameA,
      shape,
      comment: 'bigger',
    });
    expect(marked.status).toBe(201);
    expect(marked.json).toMatchObject({ artifactId: id, frameId: frameA, version: 1, number: 1 });
    const badFrame = await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
      version: 1,
      frameId: crypto.randomUUID(),
      shape,
    });
    expect(badFrame.status).toBe(404);
    expect(
      (await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, { version: 1, shape })).status,
    ).toBe(400);

    // a frame added in version 2 did not exist at version 1, and one removed in version 3 is gone
    const second = await updateArtifact(actor, id, {
      add: [{ label: 'D', kind: 'html', content: '<h1>D</h1>' }],
    });
    if (!second.ok) throw second.error;
    const frameD = second.value.frames.at(-1)?.id;
    expect(
      (
        await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
          version: 1,
          frameId: frameD,
          shape,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
          version: 2,
          frameId: frameD,
          shape,
        })
      ).status,
    ).toBe(201);
    const third = await updateArtifact(actor, id, { remove: [frameC ?? ''] });
    if (!third.ok) throw third.error;
    expect(
      (
        await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
          version: 3,
          frameId: frameC,
          shape,
        })
      ).status,
    ).toBe(404);
    // and it is still there when read at version 1, with every mark of every version listed
    const atOne = await h.api(owner, 'GET', `${api}/artifacts/${id}?version=1`);
    expect(atOne.json.frames.map((frame: { label: string }) => frame.label)).toEqual([
      'A',
      'B',
      'C',
    ]);
    expect(atOne.json.marks).toHaveLength(2);
    const latest = await h.api(owner, 'GET', `${api}/artifacts/${id}`);
    expect(latest.json.frames.map((frame: { label: string }) => frame.label)).toEqual([
      'A',
      'B',
      'D',
    ]);
    expect((await h.api(owner, 'GET', `${api}/artifacts/${id}?version=9`)).status).toBe(400);

    // an archived artifact leaves the list and is still readable by id
    await Artifact.update({ archivedAt: new Date() }, { where: { id } });
    expect((await h.api(owner, 'GET', `${api}/artifacts`)).json).toEqual([]);
    const archived = await h.api(owner, 'GET', `${api}/artifacts/${id}`);
    expect(archived.status).toBe(200);
    expect(archived.json.archivedAt).not.toBeNull();
  });
});
