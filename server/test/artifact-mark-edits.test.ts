import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The owner's edit, delete and undelete of a mark through the real HTTP layer and a real database
 * (transport/http/artifacts.ts, modules/artifacts/markEdits.ts): it decides which marks survive and
 * who may change them.
 */

let h: Harness;
const api = '/api/v1';
const PIN = { type: 'pin', points: [{ x: 5, y: 6 }] };
const MOVED_PIN = { type: 'pin', points: [{ x: 50, y: 60 }] };

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const setup = async () => {
  const { createArtifact } = await import('../modules/artifacts/artifacts');
  const owner = await h.newUser();
  const made = await createArtifact(
    { userId: owner, sessionId: null, agentId: null },
    {
      title: 'Plan',
      projectId: null,
      frames: [{ label: 'Page', kind: 'html', content: '<h1>Page</h1>' }],
    },
  );
  if (!made.ok) throw made.error;
  const id = made.value.artifact.id;
  const frameId = made.value.frames[0]?.id;
  const mark = async (comment: string) => {
    const marked = await h.api(owner, 'POST', `${api}/artifacts/${id}/marks`, {
      version: 1,
      frameId,
      shape: PIN,
      comment,
    });
    expect(marked.status).toBe(201);
    return marked.json as { id: number; number: number };
  };
  const path = (markId: number): string => `${api}/artifacts/${id}/marks/${markId}`;
  const listed = async () =>
    (await h.api(owner, 'GET', `${api}/artifacts/${id}`)).json.marks as Array<{
      number: number;
      comment: string;
      editedAt: string | null;
    }>;
  return { owner, id, mark, path, listed };
};

describe('High: the owner edits, deletes and undoes a mark', () => {
  test('High: an edit changes the comment and the shape, and stamps editedAt', async () => {
    const world = await setup();
    const first = await world.mark('Bigger');
    const edited = await h.api(world.owner, 'PATCH', world.path(first.id), {
      comment: 'Smaller',
      shape: MOVED_PIN,
    });
    expect(edited.status).toBe(200);
    expect(edited.json).toMatchObject({ comment: 'Smaller', shape: MOVED_PIN, number: 1 });
    expect(edited.json.editedAt).not.toBeNull();
    expect(edited.json.editedByOwner).toBe(false);
  });

  test('High: a redraw records the new anchor of its element', async () => {
    const world = await setup();
    const first = await world.mark('On a button');
    const anchored = { ...MOVED_PIN, anchor: { x: 192, y: 24 } };
    const edited = await h.api(world.owner, 'PATCH', world.path(first.id), { shape: anchored });
    expect(edited.status).toBe(200);
    expect(edited.json.shape).toEqual(anchored);
  });

  test('High: a redraw with another tool, an empty change and a bad id are refused (bug: a redraw with another tool)', async () => {
    const world = await setup();
    const first = await world.mark('Bigger');
    const circle = {
      type: 'circle',
      points: [
        { x: 1, y: 1 },
        { x: 9, y: 9 },
      ],
    };
    expect(
      (await h.api(world.owner, 'PATCH', world.path(first.id), { shape: circle })).status,
    ).toBe(400);
    expect((await h.api(world.owner, 'PATCH', world.path(first.id), {})).status).toBe(400);
    expect(
      (await h.api(world.owner, 'PATCH', world.path(first.id + 999), { comment: 'x' })).status,
    ).toBe(404);
  });

  test('High: another user cannot edit, delete or undo the mark (bug: an undo by someone else, or another user’s mark changed)', async () => {
    const world = await setup();
    const first = await world.mark('Mine');
    const stranger = await h.newUser();
    expect((await h.api(stranger, 'PATCH', world.path(first.id), { comment: 'x' })).status).toBe(
      404,
    );
    expect((await h.api(stranger, 'DELETE', world.path(first.id))).status).toBe(404);
    expect((await h.api(stranger, 'POST', `${world.path(first.id)}/undelete`)).status).toBe(404);
  });

  test('High: a deleted mark leaves the list, keeps its number, and cannot be edited (bug: a deleted mark still listed, a number handed out twice after a delete, or an edit accepted on a deleted mark)', async () => {
    const world = await setup();
    const first = await world.mark('Gone soon');
    const deleted = await h.api(world.owner, 'DELETE', world.path(first.id));
    expect(deleted.status).toBe(200);
    expect(deleted.json.deletedAt).not.toBeNull();
    expect(await world.listed()).toEqual([]);

    const repeat = await h.api(world.owner, 'DELETE', world.path(first.id));
    expect(repeat.status).toBe(200);
    expect(repeat.json.deletedAt).toBe(deleted.json.deletedAt);
    expect((await h.api(world.owner, 'PATCH', world.path(first.id), { comment: 'x' })).status).toBe(
      409,
    );

    const second = await world.mark('After the delete');
    expect(second.number).toBe(2);
  });

  test('High: undo brings a mark back in the window, and not after it (bug: an undo after the window)', async () => {
    const world = await setup();
    const first = await world.mark('Oops');
    await h.api(world.owner, 'DELETE', world.path(first.id));
    const back = await h.api(world.owner, 'POST', `${world.path(first.id)}/undelete`);
    expect(back.status).toBe(200);
    expect(back.json.deletedAt).toBeNull();
    expect((await world.listed()).map((mark) => mark.comment)).toEqual(['Oops']);

    await h.api(world.owner, 'DELETE', world.path(first.id));
    const { default: ArtifactMark } = await import('../database/models/ArtifactMark');
    await ArtifactMark.update(
      { deletedAt: new Date(Date.now() - 13_000) },
      { where: { id: first.id } },
    );
    const late = await h.api(world.owner, 'POST', `${world.path(first.id)}/undelete`);
    expect(late.status).toBe(409);
  });

  test('High: a mark whose deletion was sent to an agent cannot be undone', async () => {
    const world = await setup();
    const first = await world.mark('Sent then dropped');
    const [{ withArtifactMarks }, { default: Session }] = await Promise.all([
      import('../modules/artifacts/send'),
      import('../database/models/Session'),
    ]);
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: await h.newAccount(world.owner),
      userId: world.owner,
    });
    await withArtifactMarks(world.owner, world.id, sessionId, 'one');
    await h.api(world.owner, 'DELETE', world.path(first.id));
    const sent = await withArtifactMarks(world.owner, world.id, sessionId, 'two');
    expect(sent.text).toContain('DELETED Mark 1');
    const refused = await h.api(world.owner, 'POST', `${world.path(first.id)}/undelete`);
    expect(refused.status).toBe(409);
  });
});
