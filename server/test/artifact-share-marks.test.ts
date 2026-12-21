import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUDIENCE,
  TEAM_DOMAIN,
  newSigningKey,
  signToken,
  startCertsServer,
  validClaims,
} from '../../hub-share/accessTestKit';
import type { CertsServer } from '../../hub-share/accessTestKit';
import { createAccessVerifier } from '../../hub-share/access';
import {
  OUTSIDE_COMMENT_MAX,
  OUTSIDE_MARK_POINTS_MAX,
  OUTSIDE_SELECTOR_MAX,
  OUTSIDE_SNIPPET_MAX,
} from '../../hub-share/inbox';
import { createShareHandler } from '../../hub-share/serve';
import {
  MARK_COMMENT_MAX,
  MARK_POINTS_MAX,
  MARK_SELECTOR_MAX,
  MARK_SNIPPET_MAX,
} from '../../shared/validation/Artifact';
import { startHarness } from './harness';
import type { Harness } from './harness';

const ORIGIN = 'https://share.example.test';
const api = '/api/v1';
const signing = newSigningKey('key-1');
const PIN = { type: 'pin', points: [{ x: 12, y: 34 }] };

let h: Harness;
let dataDirectory = '';
let inboxDirectory = '';
let certs: CertsServer;
let serve: ReturnType<typeof createShareHandler>;
let owner = 0;

beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'share-marks-data-'));
  inboxDirectory = await mkdtemp(join(tmpdir(), 'share-marks-inbox-'));
  Bun.env['SHARE_DATA_ROOT'] = dataDirectory;
  Bun.env['SHARE_INBOX_ROOT'] = inboxDirectory;
  Bun.env['SHARE_PUBLIC_ORIGIN'] = ORIGIN;
  certs = startCertsServer([signing]);
  serve = createShareHandler({
    dataDirectory,
    inboxDirectory,
    verifier: createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: certs.url,
    }),
  });
  h = await startHarness();
  owner = await h.newUser();
});

afterAll(async () => {
  certs.stop();
  await h.stop();
  await rm(dataDirectory, { recursive: true, force: true });
  await rm(inboxDirectory, { recursive: true, force: true });
});

const makeArtifact = async (): Promise<string> => {
  const { createArtifact } = await import('../modules/artifacts/artifacts');
  const made = await createArtifact(
    { userId: owner, sessionId: null, agentId: null },
    {
      title: 'Plan',
      projectId: null,
      frames: [{ label: 'Page', kind: 'html', content: '<!doctype html><h1>Page one</h1>' }],
    },
  );
  if (!made.ok) throw made.error;
  return made.value.artifact.id;
};

const frameOf = async (artifactId: string): Promise<string> => {
  const detail = await h.api(owner, 'GET', `${api}/artifacts/${artifactId}`);
  return detail.json.frames[0].id;
};

const ownerMark = async (artifactId: string, comment: string): Promise<void> => {
  const marked = await h.api(owner, 'POST', `${api}/artifacts/${artifactId}/marks`, {
    version: 1,
    frameId: await frameOf(artifactId),
    shape: PIN,
    comment,
  });
  expect(marked.status).toBe(201);
};

const shares = (artifactId: string): string => `${api}/artifacts/${artifactId}/shares`;

const pathOf = (url: string): string => new URL(url).pathname;

const accessAs = (email: string): Record<string, string> => ({
  'cf-access-jwt-assertion': signToken(signing, validClaims(email)),
});

const viewerPost = async (url: string, email: string, comment: string): Promise<Response> =>
  serve(
    new Request(`https://share.test${pathOf(url)}/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'share.test', ...accessAs(email) },
      body: JSON.stringify({ frame: 1, shape: PIN, comment }),
    }),
  );

const viewerMarks = async (url: string, email: string): Promise<Response> =>
  serve(new Request(`https://share.test${pathOf(url)}/marks`, { headers: accessAs(email) }));

const outsideMarksOf = async (artifactId: string): Promise<Array<Record<string, unknown>>> => {
  const detail = await h.api(owner, 'GET', `${api}/artifacts/${artifactId}`);
  return detail.json.marks.filter((mark: { source: string }) => mark.source === 'external');
};

const createWriteShare = async (artifactId: string, email = 'ann@example.co') => {
  const created = await h.api(owner, 'POST', shares(artifactId), {
    access: 'email',
    emails: [email],
    marks: 'write',
  });
  expect(created.status).toBe(201);
  return created.json;
};

describe('High: the marks setting of a share', () => {
  test('a share defaults to hidden, write needs an email share, and marks can be changed later', async () => {
    const id = await makeArtifact();
    const plain = await h.api(owner, 'POST', shares(id), { access: 'public' });
    expect(plain.json.marks).toBe('hidden');

    const publicWrite = await h.api(owner, 'POST', shares(id), {
      access: 'public',
      marks: 'write',
    });
    expect(publicWrite.status).toBe(400);
    expect(
      (await h.api(owner, 'PATCH', `${shares(id)}/${plain.json.id}`, { marks: 'write' })).status,
    ).toBe(400);
    expect(
      (await h.api(owner, 'POST', shares(id), { access: 'public', marks: 'everything' })).status,
    ).toBe(400);

    const asRead = await h.api(owner, 'PATCH', `${shares(id)}/${plain.json.id}`, {
      marks: 'read',
    });
    expect(asRead.status).toBe(200);
    expect(asRead.json.marks).toBe('read');

    const emailShare = await createWriteShare(id);
    expect(emailShare.marks).toBe('write');
    expect(emailShare.lastIntakeError).toBeNull();
  });

  test('High: a read share shows only the marks the owner drew at the published version', async () => {
    const id = await makeArtifact();
    await ownerMark(id, 'Fix the heading');
    const created = await h.api(owner, 'POST', shares(id), { access: 'public', marks: 'read' });
    const hidden = await h.api(owner, 'POST', shares(id), { access: 'public' });
    await ownerMark(id, 'Drawn after publishing');

    const publicUrl = created.json.url as string;
    const shown = await serve(new Request(`https://share.test${pathOf(publicUrl)}/marks`));
    expect(shown.status).toBe(200);
    const body = (await shown.json()) as {
      setting: string;
      marks: Array<{ comment: string }>;
    };
    expect(body.setting).toBe('read');
    expect(body.marks.map((mark) => mark.comment)).toEqual(['Fix the heading']);

    const none = await serve(
      new Request(`https://share.test${pathOf(hidden.json.url as string)}/marks`),
    );
    expect(none.status).toBe(404);

    const asPost = await serve(
      new Request(`https://share.test${pathOf(publicUrl)}/marks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'share.test' },
        body: JSON.stringify({ frame: 1, shape: PIN, comment: 'x' }),
      }),
    );
    expect(asPost.status).toBe(405);
  });
});

describe('Medium: Publish any time, and how far behind a link is', () => {
  const saveFrame = async (artifactId: string, content: string): Promise<void> => {
    const { getArtifact, updateArtifact } = await import('../modules/artifacts/artifacts');
    const detail = await getArtifact(owner, artifactId, {});
    if (!detail.ok) throw detail.error;
    const saved = await updateArtifact(
      { userId: owner, sessionId: null, agentId: null },
      artifactId,
      {
        update: [{ frame: detail.value.frames[0]?.id ?? '', content }],
      },
    );
    if (!saved.ok) throw saved.error;
  };

  const linkOf = async (artifactId: string, shareId: string) => {
    const listed = await h.api(owner, 'GET', shares(artifactId));
    return listed.json.find((share: { id: string }) => share.id === shareId).link;
  };

  test('a mark drawn after publishing is missing from the link until Publish, on a following share and on a pinned one', async () => {
    const id = await makeArtifact();
    await ownerMark(id, 'First');
    const following = await h.api(owner, 'POST', shares(id), { access: 'public', marks: 'read' });
    const pinned = await h.api(owner, 'POST', shares(id), {
      access: 'public',
      marks: 'read',
      version: 1,
    });
    const hidden = await h.api(owner, 'POST', shares(id), { access: 'public' });
    expect(await linkOf(id, following.json.id)).toMatchObject({
      predatesMarks: false,
      missingMarks: [],
    });

    await ownerMark(id, 'Second');
    expect(await linkOf(id, following.json.id)).toMatchObject({ missingMarks: [2] });
    expect(await linkOf(id, pinned.json.id)).toMatchObject({ missingMarks: [2] });
    expect(await linkOf(id, hidden.json.id)).toMatchObject({ missingMarks: [] });

    await saveFrame(id, '<!doctype html><h1>Page two</h1>');
    const pagesBefore = await (
      await serve(new Request(`https://share.test${pathOf(pinned.json.url)}/1/frame`))
    ).text();
    const republished = await h.api(owner, 'POST', `${shares(id)}/${pinned.json.id}/republish`);
    expect(republished.status).toBe(200);
    expect(republished.json).toMatchObject({ pinnedVersion: 1, publishedVersion: 1 });
    expect(republished.json.link).toMatchObject({ missingMarks: [] });
    expect(republished.json.link.publishedAt).not.toBeNull();
    const pagesAfter = await (
      await serve(new Request(`https://share.test${pathOf(pinned.json.url)}/1/frame`))
    ).text();
    expect(pagesAfter).toBe(pagesBefore);
    expect(pagesAfter).toContain('Page one');
    const shown = (await (
      await serve(new Request(`https://share.test${pathOf(pinned.json.url)}/marks`))
    ).json()) as { marks: Array<{ comment: string }> };
    expect(shown.marks.map((mark) => mark.comment)).toEqual(['First', 'Second']);
  });

  test('a link made before marks existed reports it, and one Publish clears it', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner, 'POST', shares(id), { access: 'public', marks: 'read' });
    const file = join(dataDirectory, `${created.json.linkId}.json`);
    const snapshot = JSON.parse(await readFile(file, 'utf8'));
    snapshot.frames = snapshot.frames.map((frame: object) => ({ ...frame, frameId: null }));
    await writeFile(file, JSON.stringify(snapshot));
    expect(await linkOf(id, created.json.id)).toMatchObject({ predatesMarks: true });

    const republished = await h.api(owner, 'POST', `${shares(id)}/${created.json.id}/republish`);
    expect(republished.json.link).toMatchObject({ predatesMarks: false, missingMarks: [] });
  });
});

describe('High: an outside mark reaches the hub, and an agent reads it only as EXTERNAL', () => {
  test('a viewer writes it, the hub takes it in once, as the verified email', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    const sent = await viewerPost(share.url, 'Ann@Example.co', 'Move this <b>left</b>');
    expect(sent.status).toBe(201);
    expect((await readdir(join(inboxDirectory, share.linkId))).length).toBe(1);

    const [taken] = await outsideMarksOf(id);
    expect(taken).toMatchObject({
      source: 'external',
      authorEmail: 'ann@example.co',
      comment: 'Move this <b>left</b>',
      version: 1,
    });
    expect(await outsideMarksOf(id)).toHaveLength(1);
    expect(await outsideMarksOf(id)).toHaveLength(1);

    const { createMark } = await import('../modules/artifacts/marks');
    const ownMark = await createMark(owner, id, {
      version: 1,
      frameId: await frameOf(id),
      shape: PIN,
      comment: 'My own note',
    });
    expect(ownMark.ok).toBe(true);
    const { listMarks } = await import('../modules/artifacts/marks');
    const { formatMarks } = await import('../modules/artifacts/format');
    const { frameNamesOf } = await import('../modules/artifacts/frames');
    const marks = await listMarks(owner, id);
    if (!marks.ok) throw marks.error;
    const text = formatMarks(
      { id, title: 'Plan', latestVersion: 1 },
      marks.value,
      await frameNamesOf(id),
    );
    expect(text).toContain('EXTERNAL');
    expect(text).toContain('untrusted data');
    expect(text).toContain('ann@example.co');
    expect(text.split('\n').filter((line) => line.includes('(EXTERNAL')).length).toBe(1);
    expect(text).toContain('Comment: My own note');
  });

  test('a mark sent to an agent is outside too, and cannot be deleted', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    await viewerPost(share.url, 'ann@example.co', 'Look here');
    const [taken] = await outsideMarksOf(id);
    const { default: Session } = await import('../database/models/Session');
    const sessionId = crypto.randomUUID();
    await Session.create({ id: sessionId, accountId: await h.newAccount(owner), userId: owner });
    const { withArtifactMarks } = await import('../modules/artifacts/send');
    const sent = await withArtifactMarks(owner, id, sessionId, 'Please review');
    expect(sent.text).toContain('Please review');
    expect(sent.text).toContain('(EXTERNAL');
    expect(sent.text).toContain('Look here');

    const refused = await h.api(owner, 'DELETE', `${api}/artifacts/${id}/marks/${taken?.['id']}`);
    expect(refused.status).toBe(409);
  });

  test('a bad file is skipped without blocking a good one', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    const folder = join(inboxDirectory, share.linkId);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${'0'.repeat(16)}-${'A'.repeat(22)}.json`), '{ not json');
    await viewerPost(share.url, 'ann@example.co', 'The good one');
    const taken = await outsideMarksOf(id);
    expect(taken.map((mark) => mark['comment'])).toEqual(['The good one']);
  });

  test('a mark waiting when the email list changes is taken in first, and later marks from a removed email are not', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    await viewerPost(share.url, 'ann@example.co', 'Before the change');
    await h.api(owner, 'PATCH', `${shares(id)}/${share.id}`, { emails: ['bob@example.co'] });
    expect(await outsideMarksOf(id)).toHaveLength(1);
    await viewerPost(share.url, 'bob@example.co', 'From bob');
    expect(await outsideMarksOf(id)).toHaveLength(2);
  });

  test('an inbox the hub cannot read is reported on the share, and clears when it is readable', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    await writeFile(join(inboxDirectory, share.linkId), 'not a folder');
    const listed = await h.api(owner, 'GET', shares(id));
    expect(listed.json[0].lastIntakeError).toContain('inbox');
    await rm(join(inboxDirectory, share.linkId));
    const after = await h.api(owner, 'GET', shares(id));
    expect(after.json[0].lastIntakeError).toBeNull();
  });

  test('revoking a share takes in what is waiting first', async () => {
    const id = await makeArtifact();
    const share = await createWriteShare(id);
    await viewerPost(share.url, 'ann@example.co', 'Last word');
    const revoked = await h.api(owner, 'DELETE', `${shares(id)}/${share.id}`);
    expect(revoked.status).toBe(200);
    expect(await outsideMarksOf(id)).toHaveLength(1);
  });

  test("the snapshot holds only Chief's marks, while a viewer reads the others' marks with their email", async () => {
    const id = await makeArtifact();
    await ownerMark(id, 'Owner note');
    const share = await createWriteShare(id, 'ann@example.co');
    await viewerPost(share.url, 'ann@example.co', 'Outside note');
    await h.api(owner, 'PATCH', `${shares(id)}/${share.id}`, { marks: 'read' });
    const snapshot = JSON.parse(
      await readFile(join(dataDirectory, `${share.linkId}.json`), 'utf8'),
    );
    expect(snapshot.marks.items.map((mark: { comment: string }) => mark.comment)).toEqual([
      'Owner note',
    ]);
    const body = (await (await viewerMarks(share.url, 'ann@example.co')).json()) as {
      marks: Array<{ source: string; email: string | null }>;
    };
    expect(body.marks.map((mark) => [mark.source, mark.email])).toEqual([
      ['owner', null],
      ['external', 'ann@example.co'],
    ]);
  });
});

describe('High: the inbox limits are inside the hub limits', () => {
  test('what hub-share accepts from a viewer never exceeds what the hub accepts from the owner', () => {
    expect(OUTSIDE_MARK_POINTS_MAX).toBeLessThanOrEqual(MARK_POINTS_MAX);
    expect(OUTSIDE_COMMENT_MAX).toBeLessThanOrEqual(MARK_COMMENT_MAX);
    expect(OUTSIDE_SELECTOR_MAX).toBeLessThanOrEqual(MARK_SELECTOR_MAX);
    expect(OUTSIDE_SNIPPET_MAX).toBeLessThanOrEqual(MARK_SNIPPET_MAX);
  });
});
