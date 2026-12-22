import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * Proof recordings: video and screenshot frames only the hub writes (migration 153,
 * modules/artifacts/proof/), through a real database and a scratch PROOF_DATA_ROOT on disk. GitHub
 * is stubbed at the one seam cleanupProof reads it through (ReadPullState); nothing else is mocked.
 */

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };
const MIB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60_000;
const SHA = 'abc1234def5678abc1234def5678abc1234def56';

let h: Harness;
let proofRoot = '';
let user = 0;
let accountId = 0;
let projectId = 0;
let agentId = 0;

beforeAll(async () => {
  h = await startHarness();
  proofRoot = await mkdtemp(join(tmpdir(), 'proof-'));
  Bun.env['PROOF_DATA_ROOT'] = proofRoot;
  user = await h.newUser();
  accountId = await h.newAccount(user);
  projectId = await h.newProject(user, 'Thrively');
  agentId = await h.newAgent(user, {
    name: 'Coder',
    tools: ['mcp__hub__artifact_create', 'mcp__hub__artifact_update', 'mcp__hub__artifact_read'],
  });
});

afterAll(async () => {
  await h.stop();
});

const newSession = async (userId = user): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId: userId === user ? accountId : await h.newAccount(userId),
    userId,
    agentId: null,
    projectId: null,
    noProject: true,
  });
  return id;
};

const bytesOf = (size: number, fill = 7): Uint8Array => new Uint8Array(size).fill(fill);

const record = async (
  fields: {
    prNumber?: number;
    prHeadSha?: string;
    sessionId?: string | null;
    frames?: Array<{
      label: string;
      kind: 'video' | 'screenshot';
      mime: string;
      data: Uint8Array;
    }>;
    userId?: number;
  } = {},
) => {
  const { recordProof } = await import('../modules/artifacts/proof/record');
  const result = await recordProof({
    userId: fields.userId ?? user,
    sessionId: fields.sessionId === undefined ? null : fields.sessionId,
    projectId: fields.prNumber === undefined ? null : projectId,
    prNumber: fields.prNumber,
    prHeadSha: fields.prHeadSha,
    frames: fields.frames ?? [
      { label: 'Drive', kind: 'video', mime: 'video/webm', data: bytesOf(1024) },
      { label: 'Result', kind: 'screenshot', mime: 'image/png', data: bytesOf(512, 9) },
    ],
  });
  if (!result.ok) throw result.error;
  return result.value;
};

const mediaFiles = async (): Promise<Array<string>> =>
  readdir(join(proofRoot, 'media')).catch(() => []);

const countRows = async (table: string): Promise<number> => {
  const { sequelize } = await import('../database/models');
  const [row] = (await sequelize.query(`SELECT count(*)::int AS "n" FROM "${table}"`))[0] as Array<{
    n: number;
  }>;
  return row?.n ?? 0;
};

describe('the size cap', () => {
  // High tier (untrusted input). Bug caught: a cap that is off by one at 50 MB, a refusal that does
  // not say the cap (the driver cannot tell the user why), or a refused recording that still leaves
  // a file or a row behind.
  test('High: a video of 50 MB is stored and one byte more is refused naming the cap, leaving nothing', async () => {
    const { recordProof } = await import('../modules/artifacts/proof/record');
    const artifactsBefore = await countRows('artifacts');
    const filesBefore = (await mediaFiles()).length;

    const atCap = await record({
      frames: [{ label: 'Full', kind: 'video', mime: 'video/mp4', data: bytesOf(50 * MIB) }],
    });
    const [stored] = atCap.media;
    expect((await stat(join(proofRoot, 'media', stored?.id ?? ''))).size).toBe(50 * MIB);

    const over = await recordProof({
      userId: user,
      sessionId: null,
      projectId: null,
      frames: [{ label: 'Big', kind: 'video', mime: 'video/mp4', data: bytesOf(50 * MIB + 1) }],
    });
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.error.kind).toBe('invalid');
    expect(over.error.issues[0]?.path).toBe('frames.0.data');
    expect(over.error.issues[0]?.message).toContain('50 MB');
    expect(over.error.issues[0]?.message).toContain(String(50 * MIB));

    const bigShot = await recordProof({
      userId: user,
      sessionId: null,
      projectId: null,
      frames: [
        { label: 'Shot', kind: 'screenshot', mime: 'image/png', data: bytesOf(10 * MIB + 1) },
      ],
    });
    expect(bigShot.ok).toBe(false);
    if (!bigShot.ok) expect(bigShot.error.issues[0]?.message).toContain('10 MB');

    expect(await countRows('artifacts')).toBe(artifactsBefore + 1);
    expect((await mediaFiles()).length).toBe(filesBefore + 1);
    expect(await readdir(join(proofRoot, 'tmp')).catch(() => [])).toEqual([]);
  });
});

describe('no agent path', () => {
  const callTool = async (
    sessionId: string,
    tool: 'artifact_create' | 'artifact_update' | 'artifact_read',
    input: Record<string, unknown>,
  ) => {
    const { hubToolsFor } = await import('../modules/claude/tools');
    const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
    const ops = opsMadeElsewhere(
      { userId: user, sessionId, agentId },
      LIMITS,
      () => undefined,
      () => undefined,
    );
    const names = [
      'mcp__hub__artifact_create',
      'mcp__hub__artifact_update',
      'mcp__hub__artifact_read',
    ] as const;
    const set = hubToolsFor([...names], ops as unknown as HubOps, LIMITS);
    const definition = set.tools[set.names.indexOf(`mcp__hub__${tool}`)];
    if (definition === undefined) throw new Error(`no ${tool}`);
    const result = (await definition.handler(input, {})) as ToolText;
    return {
      text: result.content.map(({ text }) => text).join('\n'),
      error: result.isError === true,
    };
  };

  // High tier (authorization: proof must not be fakeable). Bug caught: an agent creating a "video"
  // or "screenshot" frame, or replacing, editing or removing a recorded one, so a PR's proof could
  // be faked or erased by the agent whose work it judges.
  test('High: artifact_create, artifact_update and artifact_read cannot make, change or remove a video or screenshot frame', async () => {
    const sessionId = await newSession();
    const proof = await record({ sessionId });
    const [videoFrame, shotFrame] = proof.frames.map((frame) => frame.id);
    const media = proof.media.map((entry) => entry.id);

    for (const kind of ['video', 'screenshot', 'api-exchanges']) {
      const created = await callTool(sessionId, 'artifact_create', {
        title: 'Faked',
        frames: [{ label: 'Fake', kind, content: media[0] }],
      });
      expect(created.error).toBe(true);
      expect(created.text).toContain('frames.0.kind');
    }

    const attempts: Array<Record<string, unknown>> = [
      { add: [{ label: 'Fake', kind: 'video', content: media[0] }] },
      { add: [{ label: 'Fake', kind: 'api-exchanges', content: media[0] }] },
      { update: [{ frame: videoFrame, content: 'replaced' }] },
      { update: [{ frame: shotFrame, label: 'Renamed' }] },
      { update: [{ frame: videoFrame, edits: [{ oldText: media[0], newText: 'x' }] }] },
      { remove: [shotFrame] },
    ];
    for (const attempt of attempts) {
      const answer = await callTool(sessionId, 'artifact_update', {
        artifact: proof.artifact.id,
        ...attempt,
      });
      expect(answer.error).toBe(true);
    }
    const removed = await callTool(sessionId, 'artifact_update', {
      artifact: proof.artifact.id,
      remove: [shotFrame],
    });
    expect(removed.text).toContain('recorded by the hub');

    const read = await callTool(sessionId, 'artifact_read', { artifact: proof.artifact.id });
    expect(read.error).toBe(false);
    expect(read.text).toContain('the hub recorded');
    for (const id of media) expect(read.text).not.toContain(id);

    const { getArtifact } = await import('../modules/artifacts/artifacts');
    const after = await getArtifact(user, proof.artifact.id, {});
    if (!after.ok) throw after.error;
    expect(after.value.version).toBe(1);
    expect(after.value.frames.map((frame) => [frame.kind, frame.content])).toEqual([
      ['video', media[0] ?? ''],
      ['screenshot', media[1] ?? ''],
    ]);
    const files = await mediaFiles();
    for (const id of media) expect(files).toContain(id);

    expect((await h.api(user, 'POST', '/api/v1/artifacts', {})).status).toBe(404);
  });
});

describe('an agent reading a proof artifact', () => {
  const readBlocks = async (
    sessionId: string,
    artifact: string,
    reader = { userId: user, agentId },
  ) => {
    const { hubToolsFor } = await import('../modules/claude/tools');
    const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
    const ops = opsMadeElsewhere(
      { userId: reader.userId, sessionId, agentId: reader.agentId },
      LIMITS,
      () => undefined,
      () => undefined,
    );
    const set = hubToolsFor(['mcp__hub__artifact_read'], ops as unknown as HubOps, LIMITS);
    const definition = set.tools[0];
    if (definition === undefined) throw new Error('no artifact_read');
    const result = (await definition.handler({ artifact }, {})) as {
      content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      isError?: boolean;
    };
    return {
      blocks: result.content,
      text: result.content.map((block) => block.text ?? '').join('\n'),
      error: result.isError === true,
    };
  };

  // Medium tier. Bug caught: a verifier that cannot see the screenshots or the route log of the
  // proof it must judge (#2253), so a UI change is judged from code. Also: an image over the cap or
  // past the total silently dropped, so a partial view is read as a full pass.
  test('Medium: each screenshot arrives as an image block with the drive route log; frames left out are named', async () => {
    const { insertOpenDrive, appendRoute, finishDrive } =
      await import('../modules/browserDriver/driveLog');
    const { MAX_SCREENSHOT_RETURNED_BYTES } = await import('../modules/browserDriver/limits');
    const sessionId = await newSession();
    const small = bytesOf(512, 9);
    const proof = await record({
      sessionId,
      frames: [
        { label: 'Drive', kind: 'video', mime: 'video/webm', data: bytesOf(1024) },
        { label: '1. Home', kind: 'screenshot', mime: 'image/png', data: small },
        {
          label: '2. Huge',
          kind: 'screenshot',
          mime: 'image/png',
          data: bytesOf(MAX_SCREENSHOT_RETURNED_BYTES + 1),
        },
      ],
    });
    const driveId = await insertOpenDrive({
      userId: user,
      sessionId,
      projectId: null,
      prNumber: null,
      prHeadSha: null,
      kind: 'script',
    });
    await appendRoute(driveId, { route: '/', at: '2026-12-11T10:00:00.000Z' });
    await appendRoute(driveId, { route: '/agents', at: '2026-12-11T10:00:05.000Z' });
    await finishDrive(driveId, {
      status: 'finished',
      endReason: 'ended',
      artifactId: proof.artifact.id,
    });

    const read = await readBlocks(sessionId, proof.artifact.id);
    expect(read.error).toBe(false);
    const images = read.blocks.filter((block) => block.type === 'image');
    expect(images).toEqual([
      { type: 'image', mimeType: 'image/png', data: Buffer.from(small).toString('base64') },
    ]);
    expect(read.text).toContain('Routes visited: / (2026-12-11T10:00:00.000Z) -> /agents');
    expect(read.text).toContain('cannot view video');
    expect(read.text).toContain('NOT SHOWN, so unchecked');
    expect(read.text).toContain('2. Huge');
    expect(read.text).not.toContain('"1. Home" (' + proof.frames[1]?.id + '): ');
  });

  // High tier (authorization). Bug caught: reading another user's proof media through artifact_read.
  test('High: another user cannot read an artifact or its screenshots', async () => {
    const sessionId = await newSession();
    const proof = await record({ sessionId });
    const stranger = await h.newUser();
    const strangerSession = await newSession(stranger);
    const strangerAgent = await h.newAgent(stranger, {
      name: 'Stranger',
      tools: ['mcp__hub__artifact_read'],
    });
    const refused = await readBlocks(strangerSession, proof.artifact.id, {
      userId: stranger,
      agentId: strangerAgent,
    });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('No such artifact');
    expect(refused.blocks.some((block) => block.type === 'image')).toBe(false);
  });
});

describe('what a recording carries', () => {
  // Medium tier. Bug caught: a recording stored without the session, time or head SHA the reviewer
  // judges it by, or with the SHA of another recording, or a file whose bytes are not the ones sent.
  test('session id, time recorded and head SHA (when given) are stored and read back over HTTP', async () => {
    const sessionId = await newSession();
    const before = Date.now();
    const withSha = await record({ sessionId, prNumber: 41, prHeadSha: SHA });
    const noSha = await record({ sessionId });
    const detail = await h.api(user, 'GET', `/api/v1/artifacts/${withSha.artifact.id}`);
    expect(detail.status).toBe(200);
    expect(detail.json.proof).toMatchObject({ sessionId, prNumber: 41, prHeadSha: SHA });
    expect(new Date(detail.json.proof.recordedAt).getTime()).toBeGreaterThanOrEqual(before - 5000);
    expect(detail.json.kinds).toEqual(['screenshot', 'video']);
    const bare = await h.api(user, 'GET', `/api/v1/artifacts/${noSha.artifact.id}`);
    expect(bare.json.proof).toMatchObject({ sessionId, prNumber: null, prHeadSha: null });

    const { sequelize } = await import('../database/models');
    const [rows] = (await sequelize.query(
      `SELECT "bytes", "sha256" FROM "artifactProofMedia" WHERE "id" = $1`,
      { bind: [withSha.media[0]?.id] },
    )) as [Array<{ bytes: string; sha256: string }>, unknown];
    expect(Number(rows[0]?.bytes)).toBe(1024);
    expect(rows[0]?.sha256).toBe(createHash('sha256').update(bytesOf(1024)).digest('hex'));
  });
});

describe('retention', () => {
  const stubPulls = (states: Record<number, 'open' | { closedAt: Date }>) => {
    const reads: Array<number> = [];
    return {
      reads,
      read: async ({ prNumber }: { prNumber: number }) => {
        reads.push(prNumber);
        const state = states[prNumber];
        if (state === undefined) throw new Error(`GitHub unreachable for ${prNumber}`);
        return state === 'open'
          ? ({ state: 'open' } as const)
          : ({ state: 'closed', closedAt: state.closedAt } as const);
      },
    };
  };

  const survivors = async (): Promise<Set<string>> => {
    const { sequelize } = await import('../database/models');
    const [rows] = (await sequelize.query(`SELECT "artifactId" FROM "artifactProofs"`)) as [
      Array<{ artifactId: string }>,
      unknown,
    ];
    return new Set(rows.map((row) => row.artifactId));
  };

  // High tier (data integrity). Bug caught: older proofs of a PR piling up (the disk fills), a
  // newer proof deleting another PR's or another user's proof, or rows deleted while their files
  // stay on disk.
  test('High: a newer proof for a PR deletes the older one’s rows and files, and no other proof', async () => {
    const first = await record({ prNumber: 100, prHeadSha: SHA });
    const otherPr = await record({ prNumber: 101 });
    const noPr = await record({});
    const stranger = await h.newUser();
    const strangersProject = await h.newProject(stranger, 'Other');
    const { recordProof } = await import('../modules/artifacts/proof/record');
    const strangers = await recordProof({
      userId: stranger,
      sessionId: null,
      projectId: strangersProject,
      prNumber: 100,
      frames: [{ label: 'S', kind: 'screenshot', mime: 'image/png', data: bytesOf(8) }],
    });
    if (!strangers.ok) throw strangers.error;

    const second = await record({ prNumber: 100, prHeadSha: 'f'.repeat(40) });
    expect(second.replacedArtifactIds).toEqual([first.artifact.id]);
    const alive = await survivors();
    expect(alive.has(first.artifact.id)).toBe(false);
    for (const kept of [second, otherPr, noPr]) expect(alive.has(kept.artifact.id)).toBe(true);
    expect(alive.has(strangers.value.artifact.id)).toBe(true);

    const files = await mediaFiles();
    for (const gone of first.media) expect(files).not.toContain(gone.id);
    for (const kept of [...second.media, ...otherPr.media, ...strangers.value.media]) {
      expect(files).toContain(kept.id);
    }
    expect(await countRows('artifactProofMedia')).toBe(
      (await mediaFiles()).filter((name) => name.length === 36).length,
    );
  });

  test('High: drives on one PR head all survive, and a drive on a new head removes only the old head’s', async () => {
    const firstDrive = await record({ prNumber: 150, prHeadSha: SHA });
    const secondDrive = await record({ prNumber: 150, prHeadSha: SHA });
    expect(secondDrive.replacedArtifactIds).toEqual([]);
    const unknownHead = await record({ prNumber: 150 });
    expect(unknownHead.replacedArtifactIds).toEqual([]);
    let alive = await survivors();
    for (const kept of [firstDrive, secondDrive, unknownHead]) {
      expect(alive.has(kept.artifact.id)).toBe(true);
    }

    const newHead = await record({ prNumber: 150, prHeadSha: 'e'.repeat(40) });
    expect([...newHead.replacedArtifactIds].sort()).toEqual(
      [firstDrive, secondDrive, unknownHead].map((gone) => gone.artifact.id).sort(),
    );
    alive = await survivors();
    expect(alive.has(newHead.artifact.id)).toBe(true);
    const files = await mediaFiles();
    for (const gone of [...firstDrive.media, ...secondDrive.media]) {
      expect(files).not.toContain(gone.id);
    }
  });

  // High tier (data integrity). Bug caught: a proof deleted while its PR is still open or closed
  // under 30 days, a closed PR's proof that never goes, a recording with no PR that stays forever,
  // GitHub read once per proof or again after the close is known, and files left on disk.
  test('High: the cleanup run deletes proof 30 days after the PR closed, or after recording when there is no PR, files included', async () => {
    const { cleanupProof } = await import('../modules/artifacts/proof/cleanup');
    const { sequelize } = await import('../database/models');
    const now = new Date();
    const open = await record({ prNumber: 200 });
    const closedRecently = await record({ prNumber: 201 });
    const closedLongAgo = await record({ prNumber: 202 });
    const unreadable = await record({ prNumber: 203 });
    const noPrFresh = await record({});
    const noPrOld = await record({});
    await sequelize.query(`UPDATE "artifactProofs" SET "recordedAt" = $2 WHERE "artifactId" = $1`, {
      bind: [noPrOld.artifact.id, new Date(now.getTime() - 31 * DAY_MS)],
    });
    await sequelize.query(`UPDATE "artifactProofs" SET "recordedAt" = $2 WHERE "artifactId" = $1`, {
      bind: [noPrFresh.artifact.id, new Date(now.getTime() - 29 * DAY_MS)],
    });

    const pulls = stubPulls({
      200: 'open',
      201: { closedAt: new Date(now.getTime() - 29 * DAY_MS) },
      202: { closedAt: new Date(now.getTime() - 31 * DAY_MS) },
    });
    const first = await cleanupProof(now, pulls.read);

    const alive = await survivors();
    for (const kept of [open, closedRecently, unreadable, noPrFresh]) {
      expect(alive.has(kept.artifact.id)).toBe(true);
    }
    for (const gone of [closedLongAgo, noPrOld]) expect(alive.has(gone.artifact.id)).toBe(false);
    expect(first.proofsDeleted).toBeGreaterThanOrEqual(2);
    expect(first.pullRequestsUnreadable).toBeGreaterThanOrEqual(1);
    const files = await mediaFiles();
    for (const gone of [...closedLongAgo.media, ...noPrOld.media]) {
      expect(files).not.toContain(gone.id);
    }
    for (const kept of [...open.media, ...closedRecently.media, ...noPrFresh.media]) {
      expect(files).toContain(kept.id);
    }
    expect([...new Set(pulls.reads.filter((number) => number >= 200))].toSorted()).toEqual([
      200, 201, 202, 203,
    ]);
    expect(pulls.reads.filter((number) => number === 200)).toHaveLength(1);

    const later = stubPulls({ 200: 'open', 203: 'open' });
    await cleanupProof(new Date(now.getTime() + DAY_MS / 2), later.read);
    expect(later.reads).not.toContain(201);
    expect(await survivors()).toContain(closedRecently.artifact.id);

    const afterThirty = await cleanupProof(new Date(now.getTime() + 2 * DAY_MS), later.read);
    expect(afterThirty.proofsDeleted).toBe(2);
    const afterwards = await survivors();
    expect(afterwards.has(closedRecently.artifact.id)).toBe(false);
    expect(afterwards.has(noPrFresh.artifact.id)).toBe(false);
    expect(afterwards.has(open.artifact.id)).toBe(true);
    expect(await mediaFiles()).not.toContain(closedRecently.media[0]?.id ?? '');
  });

  // High tier (data integrity). Bug caught: the sweep deleting a file recordProof has written but
  // whose transaction has not committed yet (the recording then has rows and no file), or temp
  // files from a crashed recording that never go.
  test('High: the sweep keeps a temp file younger than 1 hour, removes an older one and a file no row names', async () => {
    const { sweepProofFiles, writeTempFile, promoteTempFile } =
      await import('../modules/artifacts/proof/files');
    const fresh = await writeTempFile(bytesOf(4));
    const stale = await writeTempFile(bytesOf(4));
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    await utimes(stale, twoHoursAgo, twoHoursAgo);
    const orphanId = crypto.randomUUID();
    await promoteTempFile(await writeTempFile(bytesOf(4)), orphanId);
    const recorded = await record();

    const swept = await sweepProofFiles(new Date());
    expect(swept.staleTempRemoved).toBeGreaterThanOrEqual(1);
    expect(swept.orphanMediaRemoved).toBeGreaterThanOrEqual(1);
    const tempNames = await readdir(join(proofRoot, 'tmp'));
    expect(tempNames).toContain(fresh.split('/').pop() ?? '');
    expect(tempNames).not.toContain(stale.split('/').pop() ?? '');
    const media = await mediaFiles();
    expect(media).not.toContain(orphanId);
    for (const kept of recorded.media) expect(media).toContain(kept.id);

    await mkdir(join(proofRoot, 'media'), { recursive: true });
    await writeFile(join(proofRoot, 'media', 'not-a-media-id'), 'x');
    await sweepProofFiles(new Date());
    expect(await mediaFiles()).toContain('not-a-media-id');
  });
});

describe('serving a recording', () => {
  let mediaUrl = '';
  let closeMedia: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    const { startMediaListener } = await import('../modules/images/media');
    const listener = await startMediaListener(0);
    mediaUrl = `http://127.0.0.1:${listener.port}/api/v1/media/proof`;
    closeMedia = listener.close;
  });

  afterAll(async () => {
    await closeMedia();
  });

  const get = async (id: string, who: number | null, range?: string): Promise<Response> =>
    fetch(`${mediaUrl}/${id}`, {
      headers: {
        ...(who === null ? {} : { 'x-test-user': String(who) }),
        ...(range === undefined ? {} : { range }),
      },
    });

  // High tier (authorization). Bug caught: another user's recording served (an IDOR), a Range
  // request that returns the whole file or the wrong bytes (the player cannot seek), a write verb
  // that stores or replaces a recording.
  test('High: only the owner gets the bytes, whole or by range; another user gets 404 and no verb writes', async () => {
    const data = Uint8Array.from({ length: 300 }, (_, index) => index % 251);
    const recorded = await record({
      frames: [{ label: 'V', kind: 'video', mime: 'video/webm', data }],
    });
    const id = recorded.media[0]?.id ?? '';
    const stranger = await h.newUser();

    const whole = await get(id, user);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('video/webm');
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(data);

    const part = await get(id, user, 'bytes=10-19');
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 10-19/300');
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(data.slice(10, 20));
    const tail = await get(id, user, 'bytes=-5');
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(data.slice(295));
    const open = await get(id, user, 'bytes=290-');
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(data.slice(290));
    const beyond = await get(id, user, 'bytes=300-');
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe('bytes */300');

    expect((await get(id, stranger)).status).toBe(404);
    expect((await get(id, null)).status).toBe(401);
    expect((await get(crypto.randomUUID(), user)).status).toBe(404);
    expect((await get('not-a-uuid', user)).status).toBe(404);
    for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
      const refused = await fetch(`${mediaUrl}/${id}`, {
        method,
        headers: { 'x-test-user': String(user) },
        body: method === 'DELETE' ? null : 'replacement',
      });
      expect(refused.status).toBe(404);
    }
    expect(new Uint8Array(await (await get(id, user)).arrayBuffer())).toEqual(data);
  });
});
