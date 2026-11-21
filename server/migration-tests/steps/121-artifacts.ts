import { expect } from 'bun:test';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 121 (artifacts, artifactVersions, artifactMarks), over a user with a project, an agent
 * and a session, and a second user. High tier (migration; data integrity): a version is a row that
 * is never overwritten and holds at most 2 MB, a mark names a version of its own artifact and a
 * shape the module can format, a mark that has a sending session has a time, and keys never cross
 * users. Deleting a project, session or agent keeps the artifact and clears the link; deleting an
 * artifact takes its versions and marks. A pure add: no row is lost or rewritten, which the chain's
 * judgement of the up shows with no declaration here.
 */

const fixture = { user: 0, other: 0, project: 0, agent: 0, session: '', otherAgent: 0 };

const SHAPE = JSON.stringify({ type: 'pin', points: [{ x: 1, y: 2 }] });

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'artifacts');
    fixture.other = await newUser(db, 'artifacts other');
    fixture.project = await newProject(db, fixture.user);
    fixture.agent = await newAgent(db, fixture.user);
    fixture.otherAgent = await newAgent(db, fixture.other);
    const account = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.user });
  },

  // Bug caught: a kind or title outside its limits stored; an artifact naming another user's
  // project or agent; two rows for one version, or content over 2 MB; a mark on a version that does
  // not exist, a shape that is not one of the four types or has no points, a snippet past 200
  // characters, a sending session with no time; a deleted project, session or agent taking the
  // artifact (or its versions) with it, or leaving a dangling id; a deleted artifact leaving
  // versions or marks.
  afterUp: async (db) => {
    const { user, other, project, agent, session, otherAgent } = fixture;
    await db.probe(async (q) => {
      const insertArtifact = async (fields: Record<string, unknown>): Promise<string | null> => {
        const row: Record<string, unknown> = {
          userId: user,
          title: 'Pricing page',
          kind: 'html',
          ...fields,
        };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifacts" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await insertArtifact({ kind: 'pdf' })).toBe('artifacts_kind_check');
      expect(await insertArtifact({ title: '' })).toBe('artifacts_title_check');
      expect(await insertArtifact({ latestVersion: 0 })).toBe('artifacts_latestVersion_check');
      expect(await insertArtifact({ projectId: project, userId: other })).toBe(
        'artifacts_project_fkey',
      );
      expect(await insertArtifact({ createdByAgentId: otherAgent })).toBe('artifacts_agent_fkey');

      const artifactId = crypto.randomUUID();
      expect(
        await insertArtifact({
          id: artifactId,
          projectId: project,
          createdBySessionId: session,
          createdByAgentId: agent,
        }),
      ).toBeNull();
      const version = async (number: number, content: string): Promise<string | null> =>
        q.refusal(
          `INSERT INTO "artifactVersions" ("artifactId", "version", "userId", "content", "sessionId", "agentId")
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [artifactId, number, user, content, session, agent],
        );
      expect(await version(1, '<h1>One</h1>')).toBeNull();
      expect(await version(2, '<h1>Two</h1>')).toBeNull();
      expect(await version(2, 'again')).toBe('artifactVersions_pkey');
      expect(await version(0, 'zero')).toBe('artifactVersions_version_check');
      expect(await version(3, 'x'.repeat(2_097_152))).toBeNull();
      expect(await version(4, 'x'.repeat(2_097_153))).toBe('artifactVersions_content_check');

      const mark = async (fields: Record<string, unknown>): Promise<string | null> => {
        const row: Record<string, unknown> = {
          artifactId,
          userId: user,
          number: 1,
          version: 1,
          shape: SHAPE,
          ...fields,
        };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifactMarks" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await mark({})).toBeNull();
      expect(await mark({})).toBe('artifactMarks_number_key');
      expect(await mark({ number: 2, version: 9 })).toBe('artifactMarks_version_fkey');
      expect(
        await mark({
          number: 2,
          shape: JSON.stringify({ type: 'star', points: [{ x: 1, y: 1 }] }),
        }),
      ).toBe('artifactMarks_shape_check');
      expect(await mark({ number: 2, shape: JSON.stringify({ type: 'pin', points: [] }) })).toBe(
        'artifactMarks_shape_check',
      );
      expect(await mark({ number: 2, elementSnippet: 'x'.repeat(201) })).toBe(
        'artifactMarks_snippet_check',
      );
      expect(await mark({ number: 2, sentSessionId: session })).toBe('artifactMarks_sent_check');
      expect(
        await mark({ number: 2, sentSessionId: session, sentAt: new Date().toISOString() }),
      ).toBeNull();

      // the session goes: the artifact, its versions and the mark's sender stay, the links clear
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(
        await q.one(
          `SELECT "createdBySessionId" AS "made",
                  (SELECT count(*)::int FROM "artifactVersions" WHERE "artifactId" = $1) AS "versions",
                  (SELECT count(*)::int FROM "artifactVersions"
                    WHERE "artifactId" = $1 AND "sessionId" IS NOT NULL) AS "stillNamed",
                  (SELECT count(*)::int FROM "artifactMarks"
                    WHERE "artifactId" = $1 AND "sentSessionId" IS NOT NULL) AS "sentNamed"
             FROM "artifacts" WHERE "id" = $1`,
          [artifactId],
        ),
      ).toEqual({ made: null, versions: 3, stillNamed: 0, sentNamed: 0 });
      // the agent and the project go: the artifact stays with no project and no agent
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [project]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [agent]);
      expect(
        await q.one(`SELECT "projectId", "createdByAgentId" FROM "artifacts" WHERE "id" = $1`, [
          artifactId,
        ]),
      ).toEqual({ projectId: null, createdByAgentId: null });
      // the artifact goes: versions and marks go with it
      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [artifactId]);
      expect(
        await q.count(
          `SELECT (SELECT count(*) FROM "artifactVersions" WHERE "artifactId" = $1)
                + (SELECT count(*) FROM "artifactMarks" WHERE "artifactId" = $1) AS "n"`,
          [artifactId],
        ),
      ).toBe(0);
    });
  },

  // Bug caught: a down that leaves one of the three tables behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('artifacts', 'artifactVersions', 'artifactMarks')`,
      ),
    ).toBe(0);
  },
};

export default step;
