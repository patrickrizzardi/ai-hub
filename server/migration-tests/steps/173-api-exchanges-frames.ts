import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const MIB = 1024 * 1024;

const fixture = { user: 0, htmlArtifact: '', apiArtifact: '' };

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

const seedFrame = async (q: Queries, artifactId: string, kind: string): Promise<string | null> => {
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
      '0'.repeat(64),
    ],
  );

const step: Step = {
  declares: {
    constraints: {
      'artifactFrameRevisions.artifactFrameRevisions_kind_check':
        "widened: it accepts 'api-exchanges' beside the kinds it took; every old row still passes",
      'artifactProofMedia.artifactProofMedia_kind_check':
        "widened: it accepts an 'api-exchanges' JSON file of 1 byte to 4 MiB beside video and screenshot; every old row still passes",
    },
  },

  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'api-exchanges');
    fixture.htmlArtifact = await seedArtifact(db, 'Before api exchanges');
    expect(await seedFrame(db, fixture.htmlArtifact, 'html')).toBeNull();
  },

  afterUp: async (db: Db) => {
    await db.probe(async (q) => {
      const artifactId = await seedArtifact(q, 'api');
      expect(await seedFrame(q, artifactId, 'api-exchanges')).toBeNull();
      expect(await seedFrame(q, await seedArtifact(q, 'bad'), 'audio')).toBe(
        'artifactFrameRevisions_kind_check',
      );
      expect(
        await insertMedia(q, artifactId, {
          kind: 'api-exchanges',
          mime: 'application/json',
          bytes: 4 * MIB,
        }),
      ).toBeNull();
      expect(
        await insertMedia(q, artifactId, {
          kind: 'api-exchanges',
          mime: 'application/json',
          bytes: 4 * MIB + 1,
        }),
      ).toBe('artifactProofMedia_kind_check');
      expect(
        await insertMedia(q, artifactId, { kind: 'api-exchanges', mime: 'text/html', bytes: 10 }),
      ).toBe('artifactProofMedia_kind_check');
      expect(
        await insertMedia(q, artifactId, {
          kind: 'api-exchanges',
          mime: 'application/json',
          bytes: 0,
        }),
      ).toBe('artifactProofMedia_kind_check');
      expect(
        await insertMedia(q, artifactId, {
          kind: 'screenshot',
          mime: 'image/png',
          bytes: 10 * MIB,
        }),
      ).toBeNull();
    });
  },

  beforeDown: async (db: Db) => {
    fixture.apiArtifact = await seedArtifact(db, 'api to lose');
    expect(await seedFrame(db, fixture.apiArtifact, 'api-exchanges')).toBeNull();
  },

  afterDown: async (db: Db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = $1`, [
        fixture.apiArtifact,
      ]),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = $1`, [
        fixture.htmlArtifact,
      ]),
    ).toBe(1);
  },
};

export default step;
