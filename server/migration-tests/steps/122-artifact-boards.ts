import { expect } from 'bun:test';
import { newAccount, newAgent, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 122 (artifactBoards, artifactBoardFrames), over a user with a project, an agent, a
 * session and an artifact, and a second user. High tier (migration; data integrity): a title and a
 * placement stay inside their limits (NaN and infinity refused), an artifact sits on a board at
 * most once but may sit on several, keys never cross users, deleting a project, session or agent
 * keeps the board and clears the link, and deleting a board or an artifact deletes only its frames.
 * A pure add: no row is lost or rewritten, which the chain's judgement of the up shows with no
 * declaration here.
 */

const fixture = { user: 0, other: 0, project: 0, agent: 0, session: '', otherAgent: 0 };

const step: Step = {
  seed: async (db) => {
    fixture.user = await newUser(db, 'boards');
    fixture.other = await newUser(db, 'boards other');
    fixture.project = await newProject(db, fixture.user);
    fixture.agent = await newAgent(db, fixture.user);
    fixture.otherAgent = await newAgent(db, fixture.other);
    const account = await newAccount(db, fixture.user);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.user });
  },

  // Bug caught: a title outside 1 to 200 stored; a board naming another user's project or agent;
  // a frame outside 200 to 10000 px, or with a NaN or infinite position; the same artifact twice on
  // one board; a frame joining a board and an artifact of different users; a deleted project,
  // session or agent taking the board with it; a deleted artifact or board leaving frames, or
  // taking the other side with it.
  afterUp: async (db) => {
    const { user, other, project, agent, session, otherAgent } = fixture;
    await db.probe(async (q) => {
      const insertBoard = async (fields: Record<string, unknown>): Promise<string | null> => {
        const row: Record<string, unknown> = { userId: user, title: 'Landing', ...fields };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifactBoards" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await insertBoard({ title: '' })).toBe('artifactBoards_title_check');
      expect(await insertBoard({ title: 'x'.repeat(201) })).toBe('artifactBoards_title_check');
      expect(await insertBoard({ projectId: project, userId: other })).toBe(
        'artifactBoards_project_fkey',
      );
      expect(await insertBoard({ createdByAgentId: otherAgent })).toBe('artifactBoards_agent_fkey');

      const boardId = crypto.randomUUID();
      const secondBoardId = crypto.randomUUID();
      for (const id of [boardId, secondBoardId]) {
        expect(
          await insertBoard({
            id,
            projectId: project,
            createdBySessionId: session,
            createdByAgentId: agent,
          }),
        ).toBeNull();
      }
      const artifactId = crypto.randomUUID();
      const otherArtifactId = crypto.randomUUID();
      await q.rows(
        `INSERT INTO "artifacts" ("id", "userId", "title", "kind") VALUES ($1, $2, 'A', 'html'), ($3, $4, 'B', 'html')`,
        [artifactId, user, otherArtifactId, other],
      );

      const frame = async (
        board: string,
        artifact: string,
        fields: Record<string, unknown> = {},
      ): Promise<string | null> => {
        const row: Record<string, unknown> = {
          boardId: board,
          artifactId: artifact,
          userId: user,
          x: -40.5,
          y: 12,
          width: 1280,
          height: 800,
          ...fields,
        };
        const names = Object.keys(row);
        return q.refusal(
          `INSERT INTO "artifactBoardFrames" (${names.map((name) => `"${name}"`).join(', ')})
           VALUES (${names.map((_, index) => `$${index + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await frame(boardId, artifactId)).toBeNull();
      expect(await frame(boardId, artifactId)).toBe('artifactBoardFrames_pkey');
      // the same artifact on a second board is fine
      expect(await frame(secondBoardId, artifactId)).toBeNull();
      expect(await frame(boardId, otherArtifactId)).toBe('artifactBoardFrames_artifact_fkey');
      expect(await frame(boardId, otherArtifactId, { userId: other })).toBe(
        'artifactBoardFrames_board_fkey',
      );
      const second = crypto.randomUUID();
      await q.rows(
        `INSERT INTO "artifacts" ("id", "userId", "title", "kind") VALUES ($1, $2, 'C', 'html')`,
        [second, user],
      );
      expect(await frame(boardId, second, { width: 199 })).toBe('artifactBoardFrames_width_check');
      expect(await frame(boardId, second, { width: 10001 })).toBe(
        'artifactBoardFrames_width_check',
      );
      expect(await frame(boardId, second, { height: 199 })).toBe(
        'artifactBoardFrames_height_check',
      );
      expect(await frame(boardId, second, { height: 10001 })).toBe(
        'artifactBoardFrames_height_check',
      );
      expect(await frame(boardId, second, { x: 'NaN' })).toBe('artifactBoardFrames_x_check');
      expect(await frame(boardId, second, { y: 'Infinity' })).toBe('artifactBoardFrames_y_check');
      expect(await frame(boardId, second, { x: -1e9, width: 200, height: 10000 })).toBeNull();

      const frames = async (board: string): Promise<number> =>
        q.count(`SELECT count(*)::int AS "n" FROM "artifactBoardFrames" WHERE "boardId" = $1`, [
          board,
        ]);
      // the session, agent and project go: the board stays with the links cleared
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      await q.rows(`DELETE FROM "projects" WHERE "id" = $1`, [project]);
      await q.rows(`DELETE FROM "agents" WHERE "id" = $1`, [agent]);
      expect(
        await q.one(
          `SELECT "projectId", "createdBySessionId", "createdByAgentId" FROM "artifactBoards" WHERE "id" = $1`,
          [boardId],
        ),
      ).toEqual({ projectId: null, createdBySessionId: null, createdByAgentId: null });
      expect(await frames(boardId)).toBe(2);
      // an artifact goes: its frames go, the boards stay
      await q.rows(`DELETE FROM "artifacts" WHERE "id" = $1`, [second]);
      expect(await frames(boardId)).toBe(1);
      expect(await frames(secondBoardId)).toBe(1);
      // a board goes: its frames go, the artifact and the other board's frame stay
      await q.rows(`DELETE FROM "artifactBoards" WHERE "id" = $1`, [boardId]);
      expect(await frames(boardId)).toBe(0);
      expect(await frames(secondBoardId)).toBe(1);
      expect(
        await q.count(`SELECT count(*)::int AS "n" FROM "artifacts" WHERE "id" = $1`, [artifactId]),
      ).toBe(1);
    });
  },

  // Bug caught: a down that leaves one of the two tables behind, or takes the artifacts with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" IN ('artifactBoards', 'artifactBoardFrames')`,
      ),
    ).toBe(0);
  },
};

export default step;
