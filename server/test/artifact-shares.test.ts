import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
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
import { createShareHandler } from '../../hub-share/serve';
import type { HubToolName } from '../../shared/validation/Claude';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
const ORIGIN = 'https://share.example.test';
const api = '/api/v1';
const signing = newSigningKey('key-1');

let h: Harness;
let dataDirectory = '';
let certs: CertsServer;
let serve: ReturnType<typeof createShareHandler>;
const world = { owner: 0, stranger: 0, project: 0, repo: '', account: 0, agent: 0 };

beforeAll(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), 'share-data-'));
  Bun.env['SHARE_DATA_ROOT'] = dataDirectory;
  Bun.env['SHARE_PUBLIC_ORIGIN'] = ORIGIN;
  certs = startCertsServer([signing]);
  serve = createShareHandler({
    dataDirectory,
    verifier: createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: certs.url,
    }),
  });
  h = await startHarness();
  world.owner = await h.newUser();
  world.stranger = await h.newUser();
  world.account = await h.newAccount(world.owner);
  world.agent = await h.newAgent(world.owner, {
    name: 'Maker',
    tools: ['mcp__hub__artifact_create', 'mcp__hub__artifact_update'],
  });
  const project = await h.newHubProject(world.owner, 'Shared docs');
  world.project = project.id;
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repo = repoPath(project.id);
  await commitToBranch(world.repo, 'main', { 'docs/note.md': '# Repo note one' });
});

afterAll(async () => {
  certs.stop();
  await h.stop();
  await rm(dataDirectory, { recursive: true, force: true });
});

const owner = (): number => world.owner;

const makeArtifact = async (extraFrames: Array<object> = []): Promise<string> => {
  const { createArtifact } = await import('../modules/artifacts/artifacts');
  const made = await createArtifact(
    { userId: world.owner, sessionId: null, agentId: null },
    {
      title: 'Plan',
      projectId: null,
      frames: [
        { label: 'Page', kind: 'html', content: '<!doctype html><h1>Page one</h1>' },
        { label: 'Notes', kind: 'markdown', content: '# Notes\n\n<script>steal()</script>' },
        ...extraFrames,
      ] as never,
    },
  );
  if (!made.ok) throw made.error;
  return made.value.artifact.id;
};

const save = async (id: string, content: string): Promise<void> => {
  const { updateArtifact } = await import('../modules/artifacts/artifacts');
  const { getArtifact } = await import('../modules/artifacts/artifacts');
  const detail = await getArtifact(world.owner, id, {});
  if (!detail.ok) throw detail.error;
  const page = detail.value.frames.find((frame) => frame.label === 'Page');
  const saved = await updateArtifact({ userId: world.owner, sessionId: null, agentId: null }, id, {
    update: [{ frame: page?.id ?? '', content }],
  });
  if (!saved.ok) throw saved.error;
};

const shares = (id: string): string => `${api}/artifacts/${id}/shares`;

const pathOf = (url: string): string => new URL(url).pathname;

const fetchShare = async (
  url: string,
  headers: Record<string, string> = {},
  now = Date.now,
): Promise<Response> => {
  const handler =
    now === Date.now ? serve : createShareHandler({ dataDirectory, verifier: null, now });
  return handler(new Request(`https://share.test${pathOf(url)}`, { headers }));
};

describe('publish, follow, pin, revoke, expire', () => {
  test('Medium: a share serves a frozen copy that follows saves, unless pinned, until revoked or expired', async () => {
    const id = await makeArtifact([
      {
        label: 'Repo note',
        kind: 'repo',
        repo: { projectId: world.project, path: 'docs/note.md' },
      },
    ]);

    const following = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    expect(following.status).toBe(201);
    expect(following.json.url).toMatch(new RegExp(`^${ORIGIN}/s/[A-Za-z0-9_-]{22}$`));
    expect(following.json).toMatchObject({
      access: 'public',
      publishedVersion: 1,
      pinnedVersion: null,
      status: 'active',
    });

    const pinned = await h.api(owner(), 'POST', shares(id), { access: 'public', version: 1 });
    expect(pinned.json.url).not.toBe(following.json.url);

    const index = await (await fetchShare(following.json.url)).text();
    const listed = [...index.matchAll(/href="([^"]+)"/gu)].map((match) => match[1] ?? '');
    expect(listed).toHaveLength(3);

    const pageResponse = await fetchShare(`${following.json.url}/1/frame`);
    const page = await pageResponse.text();
    expect(page).toContain('<h1>Page one</h1>');
    const policyAt = page.indexOf('Content-Security-Policy');
    expect(policyAt).toBeGreaterThan(-1);
    expect(policyAt).toBeLessThan(page.indexOf('<h1>'));
    expect(page.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(pageResponse.headers.get('content-security-policy')).toContain("connect-src 'none'");

    const notes = await (await fetchShare(`${following.json.url}/2/frame`)).text();
    expect(notes).toContain('<h1>Notes</h1>');
    expect(notes).not.toContain('<script>');
    expect(notes).toContain("script-src 'none'");

    expect(await (await fetchShare(`${following.json.url}/3/frame`)).text()).toContain(
      'Repo note one',
    );

    await commitToBranch(world.repo, 'main', { 'docs/note.md': '# Repo note two' });
    expect(await (await fetchShare(`${following.json.url}/3/frame`)).text()).toContain(
      'Repo note one',
    );

    await save(id, '<!doctype html><h1>Page two</h1>');
    const afterSave = await h.api(owner(), 'GET', shares(id));
    const followingNow = afterSave.json.find((row: { id: string }) => row.id === following.json.id);
    expect(followingNow).toMatchObject({ publishedVersion: 2, lastPublishError: null });
    expect(await (await fetchShare(`${following.json.url}/1/frame`)).text()).toContain('Page two');
    expect(await (await fetchShare(`${following.json.url}/3/frame`)).text()).toContain(
      'Repo note two',
    );
    const stillPinned = await (await fetchShare(`${pinned.json.url}/1/frame`)).text();
    expect(stillPinned).toContain('Page one');
    expect(stillPinned).not.toContain('Page two');
    expect(await (await fetchShare(following.json.url)).text()).toContain(
      'can open latest (v2), no sign-in',
    );
    expect(await (await fetchShare(pinned.json.url)).text()).toContain('can open v1, no sign-in');
    const unpinned = await h.api(owner(), 'PATCH', `${shares(id)}/${pinned.json.id}`, {
      version: null,
    });
    expect(unpinned.status).toBe(200);
    expect(await (await fetchShare(pinned.json.url)).text()).toContain(
      'can open latest (v2), no sign-in',
    );

    const past = await h.api(owner(), 'PATCH', `${shares(id)}/${following.json.id}`, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(past.status).toBe(400);
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    const expiring = await h.api(owner(), 'PATCH', `${shares(id)}/${following.json.id}`, {
      expiresAt: inAnHour,
    });
    expect(expiring.status).toBe(200);
    expect(
      (await fetchShare(following.json.url, {}, () => Date.now() + 2 * 3_600_000)).status,
    ).toBe(404);

    const revoked = await h.api(owner(), 'DELETE', `${shares(id)}/${pinned.json.id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.json.status).toBe('revoked');
    expect((await fetchShare(`${pinned.json.url}/1/frame`)).status).toBe(404);
    expect((await h.api(owner(), 'DELETE', `${shares(id)}/${pinned.json.id}`)).json.status).toBe(
      'revoked',
    );
    expect(
      (await h.api(owner(), 'PATCH', `${shares(id)}/${pinned.json.id}`, { expiresAt: inAnHour }))
        .status,
    ).toBe(409);
    expect((await h.api(owner(), 'POST', `${shares(id)}/${pinned.json.id}/republish`)).status).toBe(
      409,
    );
    expect(
      (await readdir(dataDirectory)).filter((name) => name.startsWith(pinned.json.linkId)),
    ).toEqual([]);
  });

  test('Medium: a pinned share cannot be republished, and keeps its pages when its emails change', async () => {
    const id = await makeArtifact([
      {
        label: 'Repo note',
        kind: 'repo',
        repo: { projectId: world.project, path: 'docs/note.md' },
      },
    ]);
    const created = await h.api(owner(), 'POST', shares(id), {
      access: 'email',
      emails: ['Ann@Example.co'],
      version: 1,
    });
    expect(created.status).toBe(201);
    expect(created.json.emails).toEqual(['ann@example.co']);
    expect(pathOf(created.json.url)).toMatch(/^\/e\//u);
    expect(
      (await h.api(owner(), 'POST', `${shares(id)}/${created.json.id}/republish`)).status,
    ).toBe(409);

    const before = await (
      await fetchShare(`${created.json.url}/3/frame`, accessAs('ann@example.co'))
    ).text();
    await commitToBranch(world.repo, 'main', { 'docs/note.md': '# Repo note three' });
    const changed = await h.api(owner(), 'PATCH', `${shares(id)}/${created.json.id}`, {
      emails: ['bob@example.co'],
    });
    expect(changed.status).toBe(200);
    const after = await (
      await fetchShare(`${created.json.url}/3/frame`, accessAs('bob@example.co'))
    ).text();
    expect(after).toBe(before);
    expect(
      (await fetchShare(`${created.json.url}/3/frame`, accessAs('ann@example.co'))).status,
    ).toBe(403);
  });
});

const accessAs = (email: string): Record<string, string> => ({
  'cf-access-jwt-assertion': signToken(signing, validClaims(email)),
});

describe('High: who can read an email share', () => {
  test('a request with no valid token, or an email off the list, gets nothing', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), {
      access: 'email',
      emails: ['ann@example.co'],
    });
    expect((await fetchShare(created.json.url)).status).toBe(401);
    expect(
      (await fetchShare(created.json.url, { 'cf-access-jwt-assertion': 'x.y.z' })).status,
    ).toBe(401);
    expect((await fetchShare(created.json.url, accessAs('mallory@example.co'))).status).toBe(403);
    expect((await fetchShare(created.json.url, accessAs('ann@example.co'))).status).toBe(200);
    const asPublicPath = created.json.url.replace('/e/', '/s/');
    expect((await fetchShare(asPublicPath, accessAs('ann@example.co'))).status).toBe(404);
  });
});

describe('High: another user, bad input and unreadable frames', () => {
  test('a stranger cannot list, create, change, revoke or republish; input is checked', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    const mine = `${shares(id)}/${created.json.id}`;
    const { stranger } = world;
    expect((await h.api(stranger, 'GET', shares(id))).status).toBe(404);
    expect((await h.api(stranger, 'POST', shares(id), { access: 'public' })).status).toBe(404);
    expect((await h.api(stranger, 'PATCH', mine, { expiresAt: null })).status).toBe(404);
    expect((await h.api(stranger, 'DELETE', mine)).status).toBe(404);
    expect((await h.api(stranger, 'POST', `${mine}/republish`)).status).toBe(404);
    expect((await fetchShare(created.json.url)).status).toBe(200);

    for (const body of [
      { access: 'email' },
      { access: 'email', emails: ['not an email'] },
      { access: 'public', emails: ['ann@example.co'] },
      { access: 'link' },
      { access: 'public', version: 9 },
      { access: 'public', extra: 1 },
    ]) {
      expect((await h.api(owner(), 'POST', shares(id), body)).status).toBe(400);
    }
  });

  test('a repo frame that cannot be read refuses the share and leaves no file', async () => {
    const id = await makeArtifact([
      { label: 'Gone', kind: 'repo', repo: { projectId: world.project, path: 'docs/note.md' } },
    ]);
    const { runGit } = await import('./harness');
    const { mkdtemp: temporary } = await import('node:fs/promises');
    const work = await temporary(join(tmpdir(), 'rm-'));
    await rm(work, { recursive: true });
    await runGit(world.repo, ['worktree', 'add', '--quiet', work, 'main']);
    await runGit(work, ['rm', '--quiet', 'docs/note.md']);
    await runGit(work, ['commit', '--quiet', '-m', 'remove']);
    await runGit(world.repo, ['worktree', 'remove', '--force', work]);
    const before = await readdir(dataDirectory);
    const refused = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.json)).toContain('Gone');
    expect(await readdir(dataDirectory)).toEqual(before);
    await commitToBranch(world.repo, 'main', { 'docs/note.md': '# Repo note back' });
  });
});

const FILE_NOT_WRITTEN = 'The share file could not be written: ';
const FOLDER_UNUSABLE = `${FILE_NOT_WRITTEN}the share folder is missing or is not a folder`;

const withShareRoot = async <T>(root: string, work: () => Promise<T>): Promise<T> => {
  const working = Bun.env['SHARE_DATA_ROOT'];
  Bun.env['SHARE_DATA_ROOT'] = root;
  try {
    return await work();
  } finally {
    Bun.env['SHARE_DATA_ROOT'] = working;
  }
};

const addRepoFrame = async (id: string, label: string, path: string): Promise<void> => {
  const { updateArtifact } = await import('../modules/artifacts/artifacts');
  const saved = await updateArtifact({ userId: world.owner, sessionId: null, agentId: null }, id, {
    add: [{ label, kind: 'repo', repo: { projectId: world.project, path } }] as never,
  });
  if (!saved.ok) throw saved.error;
};

const removeRepoFile = async (path: string): Promise<void> => {
  const { runGit } = await import('./harness');
  const { mkdtemp: temporary } = await import('node:fs/promises');
  const work = await temporary(join(tmpdir(), 'rm-'));
  await rm(work, { recursive: true });
  await runGit(world.repo, ['worktree', 'add', '--quiet', work, 'main']);
  await runGit(work, ['rm', '--quiet', path]);
  await runGit(work, ['commit', '--quiet', '-m', `remove ${path}`]);
  await runGit(world.repo, ['worktree', 'remove', '--force', work]);
};

const onlyShare = async (id: string): Promise<Record<string, unknown>> =>
  (await h.api(owner(), 'GET', shares(id))).json[0];

describe('Medium: a save is never lost to a failed republish', () => {
  test('the save succeeds, the share records why, and a retry publishes', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    await withShareRoot('/dev/null/share', async () =>
      save(id, '<!doctype html><h1>Page three</h1>'),
    );
    const failed = await onlyShare(id);
    expect(failed).toMatchObject({ publishedVersion: 1, lastPublishError: FOLDER_UNUSABLE });
    expect(await (await fetchShare(`${created.json.url}/1/frame`)).text()).toContain('Page one');

    const retried = await h.api(owner(), 'POST', `${shares(id)}/${created.json.id}/republish`);
    expect(retried.status).toBe(200);
    expect(retried.json).toMatchObject({ publishedVersion: 2, lastPublishError: null });
    expect(await (await fetchShare(`${created.json.url}/1/frame`)).text()).toContain('Page three');
  });

  test('a failed Publish again records the reason, and a good one clears it', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    await save(id, '<!doctype html><h1>Page three</h1>');
    const republish = `${shares(id)}/${created.json.id}/republish`;
    const refused = await withShareRoot('/dev/null/share', async () =>
      h.api(owner(), 'POST', republish),
    );
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe(FOLDER_UNUSABLE);
    expect(await onlyShare(id)).toMatchObject({ lastPublishError: FOLDER_UNUSABLE });
    expect((await h.api(owner(), 'POST', republish)).json).toMatchObject({
      lastPublishError: null,
    });
  });
});

describe('Medium: a version that cannot be published says why, naming the frame', () => {
  const frameCases: Array<{
    name: string;
    label: string;
    path: string;
    reason: RegExp;
    breakFile: () => Promise<void>;
  }> = [
    {
      name: 'a repo file that no longer exists',
      label: 'Gone',
      path: 'docs/gone.md',
      breakFile: async () => removeRepoFile('docs/gone.md'),
      reason:
        /^Frame "Gone" cannot be shared: Nothing at path "docs\/gone\.md" at the project's default branch \(commit [0-9a-f]+\)$/u,
    },
    {
      name: 'a binary repo file',
      label: 'Blob',
      path: 'docs/blob.bin',
      breakFile: async () =>
        commitToBranch(world.repo, 'main', { 'docs/blob.bin': 'GIF89a\u0000binary' }),
      reason:
        /^Frame "Blob" cannot be shared: "docs\/blob\.bin" at the project's default branch \(commit [0-9a-f]+\) is a binary file$/u,
    },
    {
      name: 'an over-size repo file',
      label: 'Huge',
      path: 'docs/huge.txt',
      breakFile: async () =>
        commitToBranch(world.repo, 'main', { 'docs/huge.txt': 'x'.repeat(2 * 1024 * 1024 + 1) }),
      reason:
        /^Frame "Huge" cannot be shared: "docs\/huge\.txt" at the project's default branch \(commit [0-9a-f]+\) is over the 2 MB read cap, so it is not shown$/u,
    },
  ];

  test.each(frameCases)('$name is recorded on the share a save could not publish', async (one) => {
    await commitToBranch(world.repo, 'main', { [one.path]: 'readable at first' });
    const id = await makeArtifact();
    await h.api(owner(), 'POST', shares(id), { access: 'public' });
    await addRepoFrame(id, one.label, one.path);
    await one.breakFile();
    await save(id, '<!doctype html><h1>Page three</h1>');
    const failed = await onlyShare(id);
    expect(failed).toMatchObject({ publishedVersion: 2 });
    expect(String(failed['lastPublishError'])).toMatch(one.reason);
  });

  test('a version with only recordings says there is nothing to share', async () => {
    const { freezeFrames } = await import('../modules/artifacts/share/freeze');
    const outcome = await freezeFrames(owner(), [
      { kind: 'video' },
      { kind: 'screenshot' },
    ] as never).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(outcome).toBe(
      'Nothing to share: this version has only recordings, which a share leaves out',
    );
  });

  test('a catch-up that fails records why and leaves the link on its old version', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    const { default: ArtifactShare } = await import('../database/models/ArtifactShare');
    await ArtifactShare.update(
      { expiresAt: new Date(Date.now() - 1000) },
      { where: { id: created.json.id } },
    );
    await commitToBranch(world.repo, 'main', { 'docs/catchup.md': '# there for now' });
    await addRepoFrame(id, 'Gone', 'docs/catchup.md');
    await removeRepoFile('docs/catchup.md');
    const extended = await h.api(owner(), 'PATCH', `${shares(id)}/${created.json.id}`, {
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(extended.status).toBe(200);
    expect(extended.json).toMatchObject({ publishedVersion: 1, status: 'active' });
    expect(extended.json.lastPublishError).toStartWith(
      'Frame "Gone" cannot be shared: Nothing at path',
    );
  });
});

describe('Medium: a following share that missed saves catches up when it is changed', () => {
  test('extending an expired following share serves the latest version, not the one it expired at', async () => {
    const id = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(id), { access: 'public' });
    const { default: ArtifactShare } = await import('../database/models/ArtifactShare');
    await ArtifactShare.update(
      { expiresAt: new Date(Date.now() - 1000) },
      { where: { id: created.json.id } },
    );
    await save(id, '<!doctype html><h1>Page missed</h1>');
    const extended = await h.api(owner(), 'PATCH', `${shares(id)}/${created.json.id}`, {
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(extended.status).toBe(200);
    expect(extended.json).toMatchObject({ publishedVersion: 2, status: 'active' });
    expect(await (await fetchShare(`${created.json.url}/1/frame`)).text()).toContain('Page missed');
  });
});

describe('Medium: the agent that saves is told the artifact is public', () => {
  test('artifact_update names the public link, and says nothing when there is no share', async () => {
    const { default: Session } = await import('../database/models/Session');
    const { hubToolsFor } = await import('../modules/claude/tools');
    const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
    const sessionId = crypto.randomUUID();
    await Session.create({
      id: sessionId,
      accountId: world.account,
      userId: world.owner,
      agentId: world.agent,
      projectId: null,
      noProject: true,
    });
    const ops = opsMadeElsewhere(
      { userId: world.owner, sessionId, agentId: world.agent },
      LIMITS,
      () => undefined,
      () => undefined,
    );
    const names = ['mcp__hub__artifact_update'] as const satisfies ReadonlyArray<HubToolName>;
    const set = hubToolsFor([...names], ops as unknown as HubOps, LIMITS);
    const definition = set.tools[0];
    if (definition === undefined) throw new Error('no artifact_update');
    const update = async (artifact: string, title: string): Promise<string> => {
      const result = (await definition.handler({ artifact, title }, {})) as ToolText;
      return result.content.map(({ text }) => text).join('\n');
    };

    const unshared = await makeArtifact();
    expect(await update(unshared, 'Renamed')).not.toContain('shared outside the hub');

    const sharedId = await makeArtifact();
    const created = await h.api(owner(), 'POST', shares(sharedId), { access: 'public' });
    const text = await update(sharedId, 'Renamed');
    expect(text).toContain('PUBLIC');
    expect(text).toContain(created.json.url);
  });
});
