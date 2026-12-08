import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newProject, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  user: 0,
  project: 0,
  artifact: '',
  htmlFrame: '',
  repoArtifact: '',
  repoFrame: '',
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

const seedFrame = async (q: Queries, artifactId: string): Promise<string> => {
  const frameId = crypto.randomUUID();
  await q.rows(
    `INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "width", "position")
     VALUES ($1, $2, $3, 1280, 0)`,
    [frameId, artifactId, fixture.user],
  );
  return frameId;
};

interface RevisionFields {
  kind: string;
  content: string;
  repoProjectId: number | null;
  repoPath: string | null;
  repoRef: string | null;
}

const insertRevision = async (
  q: Queries,
  { artifactId, frameId }: { artifactId: string; frameId: string },
  fields: RevisionFields,
): Promise<string | null> =>
  q.refusal(
    `INSERT INTO "artifactFrameRevisions"
       ("frameId", "version", "artifactId", "userId", "label", "kind", "content",
        "repoProjectId", "repoPath", "repoRef")
     VALUES ($1, 1, $2, $3, 'f', $4, $5, $6, $7, $8)`,
    [
      frameId,
      artifactId,
      fixture.user,
      fields.kind,
      fields.content,
      fields.repoProjectId,
      fields.repoPath,
      fields.repoRef,
    ],
  );

const repoFields = (overrides: Partial<RevisionFields> = {}): RevisionFields => ({
  kind: 'repo',
  content: '',
  repoProjectId: fixture.project,
  repoPath: 'docs/feature-map.html',
  repoRef: 'main',
  ...overrides,
});

const step: Step = {
  declares: {
    constraints: {
      'artifactFrameRevisions.artifactFrameRevisions_kind_check':
        "widened: it accepts 'repo' beside 'html', 'markdown', 'video' and 'screenshot'; every old row still passes",
    },
  },

  seed: async (db: Db) => {
    fixture.user = await newUser(db, 'repo-frames');
    fixture.project = await newProject(db, fixture.user, 'repo-frames');
    fixture.artifact = await seedArtifact(db, 'Before repo frames');
    fixture.htmlFrame = await seedFrame(db, fixture.artifact);
    await db.rows(
      `INSERT INTO "artifactFrameRevisions" ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
       VALUES ($1, 1, $2, $3, 'f', 'html', '<h1>A</h1>')`,
      [fixture.htmlFrame, fixture.artifact, fixture.user],
    );
  },

  // High: a repo frame stored with content, with no path, or with a repo link on a frame of
  // another kind (the viewer would then show stored text where the file should be); a deleted
  // project that deletes the frame's history instead of leaving it pointing nowhere.
  afterUp: async (db: Db) => {
    expect(
      await db.rows(
        `SELECT "kind", "content", "repoProjectId", "repoPath", "repoRef"
           FROM "artifactFrameRevisions" WHERE "artifactId" = $1`,
        [fixture.artifact],
      ),
    ).toEqual([
      { kind: 'html', content: '<h1>A</h1>', repoProjectId: null, repoPath: null, repoRef: null },
    ]);

    await db.probe(async (q) => {
      const artifactId = await seedArtifact(q, 'repo');
      const where = { artifactId, frameId: await seedFrame(q, artifactId) };
      const fresh = async (): Promise<{ artifactId: string; frameId: string }> => {
        const another = await seedArtifact(q, 'repo another');
        return { artifactId: another, frameId: await seedFrame(q, another) };
      };

      expect(await insertRevision(q, where, repoFields())).toBeNull();
      expect(await insertRevision(q, await fresh(), repoFields({ repoRef: null }))).toBeNull();
      expect(
        await insertRevision(q, await fresh(), repoFields({ repoProjectId: null })),
      ).toBeNull();
      expect(await insertRevision(q, await fresh(), repoFields({ content: 'stored' }))).toBe(
        'artifactFrameRevisions_repo_check',
      );
      expect(await insertRevision(q, await fresh(), repoFields({ repoPath: null }))).toBe(
        'artifactFrameRevisions_repo_check',
      );
      expect(await insertRevision(q, await fresh(), repoFields({ repoRef: '' }))).toBe(
        'artifactFrameRevisions_repo_check',
      );
      expect(
        await insertRevision(
          q,
          await fresh(),
          repoFields({ kind: 'html', content: 'x', repoProjectId: null, repoRef: null }),
        ),
      ).toBe('artifactFrameRevisions_repo_check');
      expect(
        await insertRevision(q, await fresh(), repoFields({ repoProjectId: 999_999_999 })),
      ).toBe('artifactFrameRevisions_repoProject_fkey');

      expect(
        await q.count(
          `SELECT count(*)::int AS "n" FROM "artifactFrameRevisions" WHERE "artifactId" = $1`,
          [artifactId],
        ),
      ).toBe(1);
    });
  },

  beforeDown: async (db: Db) => {
    fixture.repoArtifact = await seedArtifact(db, 'repo frame to lose');
    fixture.repoFrame = await seedFrame(db, fixture.repoArtifact);
    expect(
      await insertRevision(
        db,
        { artifactId: fixture.repoArtifact, frameId: fixture.repoFrame },
        repoFields(),
      ),
    ).toBeNull();
    await db.rows(`DELETE FROM "projects" WHERE "id" = $1`, [fixture.project]);
    expect(
      await db.rows(
        `SELECT "kind", "repoProjectId", "repoPath" FROM "artifactFrameRevisions"
          WHERE "frameId" = $1`,
        [fixture.repoFrame],
      ),
    ).toEqual([{ kind: 'repo', repoProjectId: null, repoPath: 'docs/feature-map.html' }]);
  },

  // Bug caught: a down that leaves a repo-kind revision the old CHECK refuses (the migration then
  // fails half way), or that deletes a frame of another kind.
  afterDown: async (db: Db) => {
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "artifactFrames" WHERE "id" = $1`, [
        fixture.repoFrame,
      ]),
    ).toBe(0);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "artifactFrameRevisions" WHERE "frameId" = $1`,
        [fixture.htmlFrame],
      ),
    ).toBe(1);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'artifactFrameRevisions' AND column_name LIKE 'repo%'`,
      ),
    ).toBe(0);
  },
};

export default step;
