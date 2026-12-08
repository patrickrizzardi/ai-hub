import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const MIB = 1024 * 1024;

const fixture = {
  user: 0,
  session: '',
  artifact: '',
  htmlFrame: '',
  markdownFrame: '',
  proofArtifact: '',
};

const seedArtifact = async (q: Queries, title: string): Promise<string> => {
  const id = crypto.randomUUID();
  await q.rows(
    `INSERT INTO "artifacts" ("id", "userId", "title", "latestVersion") VALUES ($1, $2, $3, 1)`,
    [id, fixture.user, title],
  );
  await q.rows(
    `INSERT INTO "artifactVersions" ("artifactId", "version", "userId") VALUES ($1, 1, $2)`,
    [id, fixture.user],
  );
  return id;
};

const seedFrame = async (
  q: Queries,
  {
    artifactId,
    position,
    kind,
    content,
  }: { artifactId: string; position: number; kind: string; content: string },
): Promise<string> => {
  const frameId = crypto.randomUUID();
  await q.rows(
    `INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "width", "position")
     VALUES ($1, $2, $3, 1280, $4)`,
    [frameId, artifactId, fixture.user, position],
  );
  await q.rows(
    `INSERT INTO "artifactFrameRevisions" ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
     VALUES ($1, 1, $2, $3, 'f', $4, $5)`,
    [frameId, artifactId, fixture.user, kind, content],
  );
  return frameId;
};

const insertMedia = async (
  q: Queries,
  artifactId: string,
  fields: { kind: string; mime: string; bytes: number },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "artifactProofMedia" ("id", "artifactId", "userId", "kind", "mime", "bytes", "sha256")
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      crypto.randomUUID(),
      artifactId,
      fixture.user,
      fields.kind,
      fields.mime,
      fields.bytes,
      'a'.repeat(64),
    ],
  );

const insertProof = async (
  q: Queries,
  artifactId: string,
  fields: { prNumber: number | null; prHeadSha: string | null; prClosedAt?: string | null },
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "artifactProofs" ("artifactId", "userId", "sessionId", "prNumber", "prHeadSha", "prClosedAt")
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      artifactId,
      fixture.user,
      fixture.session,
      fields.prNumber,
      fields.prHeadSha,
      fields.prClosedAt ?? null,
    ],
  );

const step: Step = {
  declares: {
    constraints: {
      'artifactFrameRevisions.artifactFrameRevisions_kind_check':
        "widened: it accepts 'video' and 'screenshot' beside 'html' and 'markdown'; every old row still passes",
    },
  },

  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'proof');
    const account = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.user });
    fixture.artifact = await seedArtifact(db, 'Before proof');
    fixture.htmlFrame = await seedFrame(db, {
      artifactId: fixture.artifact,
      position: 0,
      kind: 'html',
      content: '<h1>A</h1>',
    });
    fixture.markdownFrame = await seedFrame(db, {
      artifactId: fixture.artifact,
      position: 1,
      kind: 'markdown',
      content: '# B',
    });
  },

  // High: a widened CHECK that rewrites or rejects the html and markdown frames from before, or
  // that accepts a kind outside the four; a media row over its kind's cap or of the wrong type; a
  // proof row with a malformed SHA, a PR close time with no PR, or one that outlives its artifact.
  afterUp: async (db: Db) => {
    expect(
      await db.rows(
        `SELECT "frameId", "kind", "content" FROM "artifactFrameRevisions"
          WHERE "artifactId" = $1 ORDER BY "frameId"`,
        [fixture.artifact],
      ),
    ).toEqual(
      [
        { frameId: fixture.htmlFrame, kind: 'html', content: '<h1>A</h1>' },
        { frameId: fixture.markdownFrame, kind: 'markdown', content: '# B' },
      ].toSorted((a, b) => a.frameId.localeCompare(b.frameId)),
    );

    await db.probe(async (q) => {
      const kindInsert = async (kind: string): Promise<string | null> => {
        const artifactId = await seedArtifact(q, 'kinds');
        const frameId = crypto.randomUUID();
        await q.rows(
          `INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "width", "position")
           VALUES ($1, $2, $3, 1280, 0)`,
          [frameId, artifactId, fixture.user],
        );
        return q.refusal(
          `INSERT INTO "artifactFrameRevisions" ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
           VALUES ($1, 1, $2, $3, 'f', $4, 'x')`,
          [frameId, artifactId, fixture.user, kind],
        );
      };
      for (const accepted of ['html', 'markdown', 'video', 'screenshot']) {
        expect(await kindInsert(accepted)).toBeNull();
      }
      expect(await kindInsert('audio')).toBe('artifactFrameRevisions_kind_check');

      const proof = await seedArtifact(q, 'proof');
      expect(await insertProof(q, proof, { prNumber: 7, prHeadSha: 'abc1234' })).toBeNull();
      const noPr = await seedArtifact(q, 'no pr');
      expect(await insertProof(q, noPr, { prNumber: null, prHeadSha: null })).toBeNull();
      const bad = await seedArtifact(q, 'bad');
      expect(await insertProof(q, bad, { prNumber: 0, prHeadSha: null })).toBe(
        'artifactProofs_prNumber_check',
      );
      expect(await insertProof(q, bad, { prNumber: 1, prHeadSha: 'NOT-A-SHA' })).toBe(
        'artifactProofs_prHeadSha_check',
      );
      expect(
        await insertProof(q, bad, {
          prNumber: null,
          prHeadSha: null,
          prClosedAt: '2026-01-01T00:00:00Z',
        }),
      ).toBe('artifactProofs_prClosedAt_check');

      expect(
        await insertMedia(q, proof, { kind: 'video', mime: 'video/mp4', bytes: 50 * MIB }),
      ).toBeNull();
      expect(
        await insertMedia(q, proof, { kind: 'video', mime: 'video/mp4', bytes: 50 * MIB + 1 }),
      ).toBe('artifactProofMedia_kind_check');
      expect(
        await insertMedia(q, proof, { kind: 'screenshot', mime: 'image/png', bytes: 10 * MIB }),
      ).toBeNull();
      expect(
        await insertMedia(q, proof, { kind: 'screenshot', mime: 'image/png', bytes: 10 * MIB + 1 }),
      ).toBe('artifactProofMedia_kind_check');
      expect(await insertMedia(q, proof, { kind: 'video', mime: 'image/png', bytes: 1 })).toBe(
        'artifactProofMedia_kind_check',
      );
      expect(await insertMedia(q, proof, { kind: 'video', mime: 'video/mp4', bytes: 0 })).toBe(
        'artifactProofMedia_kind_check',
      );

      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [proof]);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "artifactProofs" WHERE "artifactId" = $1`, [
          proof,
        ]),
      ).toBe(0);
      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "artifactProofMedia" WHERE "artifactId" = $1`,
          [proof],
        ),
      ).toBe(0);
    });
  },

  // The down deletes the proof artifacts and their frames, which the old CHECK cannot hold, and
  // keeps every other artifact.
  beforeDown: async (db: Db) => {
    fixture.proofArtifact = await seedArtifact(db, 'proof to lose');
    await seedFrame(db, {
      artifactId: fixture.proofArtifact,
      position: 0,
      kind: 'video',
      content: crypto.randomUUID(),
    });
    expect(
      await insertProof(db, fixture.proofArtifact, { prNumber: 3, prHeadSha: null }),
    ).toBeNull();
    expect(
      await insertMedia(db, fixture.proofArtifact, {
        kind: 'video',
        mime: 'video/webm',
        bytes: 5,
      }),
    ).toBeNull();
  },

  // Bug caught: a down that leaves a video frame the old CHECK refuses (the migration then fails
  // half way), leaves the proof tables behind, or deletes an artifact an agent made.
  afterDown: async (db: Db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = ANY($1::uuid[])`, [
        [fixture.artifact],
      ]),
    ).toBe(1);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = $1`, [
        fixture.proofArtifact,
      ]),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactFrameRevisions" WHERE "artifactId" = $1`,
        [fixture.artifact],
      ),
    ).toBe(2);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name IN ('artifactProofs', 'artifactProofMedia')`,
      ),
    ).toBe(0);
    await db.probe(async (q) => {
      const artifactId = await seedArtifact(q, 'old check');
      const frameId = crypto.randomUUID();
      await q.rows(
        `INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "width", "position")
         VALUES ($1, $2, $3, 1280, 0)`,
        [frameId, artifactId, fixture.user],
      );
      expect(
        await q.refusal(
          `INSERT INTO "artifactFrameRevisions" ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
           VALUES ($1, 1, $2, $3, 'f', 'video', 'x')`,
          [frameId, artifactId, fixture.user],
        ),
      ).toBe('artifactFrameRevisions_kind_check');
    });
  },
};

export default step;
