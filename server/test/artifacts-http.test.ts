import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The artifact flow through the real HTTP layer and a real database (transport/http/artifacts.ts,
 * modules/artifacts/). Medium tier: one flow test, since each step reads what the one before wrote.
 * Bug caught: a multi-frame artifact listed with the wrong frame count or read with its frames in
 * the wrong order, a mark accepted on a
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
  test('create, read, mark a frame, and hide an archived artifact', async () => {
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
        { label: 'B', kind: 'markdown', content: '# B' },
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

    // the detail has the frames in the order they were made, which is the tab order
    const detail = await h.api(owner, 'GET', `${api}/artifacts/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.version).toBe(1);
    expect(detail.json.frames).toMatchObject([
      { id: frameA, label: 'A', kind: 'html', width: 1280, position: 0 },
      { id: frameB, label: 'B', kind: 'markdown', position: 1 },
      { id: frameC, label: 'C', kind: 'html', position: 2 },
    ]);
    expect(detail.json.marks).toEqual([]);
    expect((await h.api(stranger, 'GET', `${api}/artifacts/${id}`)).status).toBe(404);

    // a mark names a frame of the artifact that exists at its version
    const marked = await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
      version: 1,
      frameId: frameA,
      shape,
      comment: 'bigger',
    });
    expect(marked.status).toBe(201);
    expect(marked.json).toMatchObject({ artifactId: id, frameId: frameA, version: 1, number: 1 });
    // a mark keeps the top-left of the element it was drawn on, so a viewer can follow the element
    const anchoredMark = await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
      version: 1,
      frameId: frameA,
      shape: { ...shape, anchor: { x: 192, y: 24 } },
      comment: 'follows',
      elementSelector: 'h2.ph',
      elementSnippet: 'Insights',
    });
    expect(anchoredMark.status).toBe(201);
    expect(anchoredMark.json.shape).toMatchObject({ anchor: { x: 192, y: 24 } });
    expect(
      (
        await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
          version: 1,
          frameId: frameA,
          shape: { ...shape, anchor: { x: 'left', y: 24 } },
        })
      ).status,
    ).toBe(400);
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
    expect(atOne.json.marks).toHaveLength(3);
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

describe('listing artifacts by project and by session tree', () => {
  /*
   * Medium tier, one flow. Bug caught: the project filter leaking another project's artifacts, the
   * session list missing a grandchild's or a hand-off predecessor's artifact or including an
   * unrelated session's, and another user's session or artifacts being readable.
   */
  test('filters by project, and lists a session tree with its hand-off chain', async () => {
    const [{ createArtifact }, { default: Session }] = await Promise.all([
      import('../modules/artifacts/artifacts'),
      import('../database/models/Session'),
    ]);
    const [owner, stranger] = await Promise.all([h.newUser(), h.newUser()]);
    const [accountId, projectA, projectB] = await Promise.all([
      h.newAccount(owner),
      h.newProject(owner, 'Alpha'),
      h.newProject(owner, 'Beta'),
    ]);
    const newSession = async (parentSessionId: string | null, extra = {}): Promise<string> => {
      const id = crypto.randomUUID();
      await Session.create({
        id,
        accountId,
        userId: owner,
        parentSessionId,
        projectId: null,
        noProject: true,
        ...extra,
      });
      return id;
    };
    const leader = await newSession(null);
    const child = await newSession(leader);
    const grandchild = await newSession(child);
    const unrelated = await newSession(null);
    const predecessor = await newSession(null);
    await Session.update({ replacedBySessionId: leader }, { where: { id: predecessor } });

    const make = async (
      userId: number,
      sessionId: string | null,
      title: string,
      projectId: number | null,
    ): Promise<string> => {
      const made = await createArtifact(
        { userId, sessionId, agentId: null },
        { title, projectId, frames: [{ label: 'A', kind: 'markdown', content: '# A' }] },
      );
      if (!made.ok) throw made.error;
      return made.value.artifact.id;
    };
    const ids = {
      leader: await make(owner, leader, 'leader', projectA),
      grandchild: await make(owner, grandchild, 'grandchild', projectB),
      predecessor: await make(owner, predecessor, 'predecessor', null),
      unrelated: await make(owner, unrelated, 'unrelated', projectA),
    };
    await make(stranger, null, 'stranger', null);
    const listed = async (url: string): Promise<Array<string>> => {
      const response = await h.api(owner, 'GET', `${api}${url}`);
      expect(response.status).toBe(200);
      return response.json.map((artifact: { id: string }) => artifact.id);
    };

    // by project: one project, none, and a value that is neither
    expect((await listed(`/artifacts?projectId=${projectA}`)).toSorted()).toEqual(
      [ids.leader, ids.unrelated].toSorted(),
    );
    expect(await listed(`/artifacts?projectId=${projectB}`)).toEqual([ids.grandchild]);
    expect(await listed('/artifacts?projectId=none')).toEqual([ids.predecessor]);
    expect((await h.api(owner, 'GET', `${api}/artifacts?projectId=abc`)).status).toBe(400);

    // by session tree, newest edit first: the leader's own, its grandchild's and its hand-off
    // predecessor's, never an unrelated session's
    expect(await listed(`/sessions/${leader}/artifacts`)).toEqual([
      ids.predecessor,
      ids.grandchild,
      ids.leader,
    ]);
    expect(await listed(`/sessions/${grandchild}/artifacts`)).toEqual([ids.grandchild]);
    expect(await listed(`/sessions/${unrelated}/artifacts`)).toEqual([ids.unrelated]);
    const first = (await h.api(owner, 'GET', `${api}/sessions/${leader}/artifacts`)).json[0];
    expect(first).toMatchObject({
      frameCount: 1,
      kinds: ['markdown'],
      createdBySessionId: predecessor,
    });

    // another user sees neither the session nor the owner's artifacts
    expect((await h.api(stranger, 'GET', `${api}/sessions/${leader}/artifacts`)).status).toBe(404);
    expect((await h.api(stranger, 'GET', `${api}/artifacts?projectId=${projectA}`)).json).toEqual(
      [],
    );
  });
});
