import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Artifact boards (shared/validation/ArtifactBoard.ts, modules/artifacts/boards.ts): a board groups
 * artifacts as frames on one canvas. It does not replace them: each frame stays its own artifact
 * with its own versions, marks and link. Only tables are added; no existing row is read or changed.
 *
 *  - artifactBoards: one row per board. `userId` is the owner (every agent of the user reads and
 *    edits it). `projectId` is the project it was filed under, null for none; deleting the project
 *    keeps the board and clears it. `createdBySessionId` and `createdByAgentId` say who made it and
 *    are cleared when that session or agent is deleted. `updatedAt` is raised by the module on any
 *    change to the board or one of its frames.
 *  - artifactBoardFrames: where one artifact sits on one board: `x` and `y` (any finite number) and
 *    `width` and `height` (200 to 10000 px each). The key is (boardId, artifactId): an artifact
 *    sits on a board at most once and may sit on several boards. Deleting the board, or the
 *    artifact, deletes its frames (the artifact or board itself stays when the other goes).
 *
 * Every key to an owned row carries userId, so the database refuses a row across users. Deleting a
 * user deletes their boards. The down drops both tables and with them every board and placement;
 * the artifacts stay.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "artifactBoards" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "title" TEXT NOT NULL,
       "createdBySessionId" UUID,
       "createdByAgentId" BIGINT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifactBoards_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "artifactBoards_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
       CONSTRAINT "artifactBoards_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactBoards_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE,
       CONSTRAINT "artifactBoards_session_fkey" FOREIGN KEY ("createdBySessionId", "userId")
         REFERENCES "sessions" ("id", "userId")
         ON DELETE SET NULL ("createdBySessionId") ON UPDATE CASCADE,
       CONSTRAINT "artifactBoards_agent_fkey" FOREIGN KEY ("createdByAgentId", "userId")
         REFERENCES "agents" ("id", "userId")
         ON DELETE SET NULL ("createdByAgentId") ON UPDATE CASCADE
     )`,
  );
  // the owner's list, newest edit first; also the cascade from users
  await run(
    transaction,
    `CREATE INDEX "artifactBoards_userId_updatedAt" ON "artifactBoards" ("userId", "updatedAt" DESC)`,
  );
  // serve the SET NULL when a project, session or agent is deleted
  await run(
    transaction,
    `CREATE INDEX "artifactBoards_projectId" ON "artifactBoards" ("projectId")
       WHERE "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactBoards_createdBySessionId" ON "artifactBoards" ("createdBySessionId")
       WHERE "createdBySessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactBoards_createdByAgentId" ON "artifactBoards" ("createdByAgentId")
       WHERE "createdByAgentId" IS NOT NULL`,
  );

  // BETWEEN refuses NaN and the infinities, which sort above every number
  await run(
    transaction,
    `CREATE TABLE "artifactBoardFrames" (
       "boardId" UUID NOT NULL,
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "x" DOUBLE PRECISION NOT NULL,
       "y" DOUBLE PRECISION NOT NULL,
       "width" DOUBLE PRECISION NOT NULL,
       "height" DOUBLE PRECISION NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       PRIMARY KEY ("boardId", "artifactId"),
       CONSTRAINT "artifactBoardFrames_x_check" CHECK ("x" BETWEEN -1e300 AND 1e300),
       CONSTRAINT "artifactBoardFrames_y_check" CHECK ("y" BETWEEN -1e300 AND 1e300),
       CONSTRAINT "artifactBoardFrames_width_check" CHECK ("width" BETWEEN 200 AND 10000),
       CONSTRAINT "artifactBoardFrames_height_check" CHECK ("height" BETWEEN 200 AND 10000),
       CONSTRAINT "artifactBoardFrames_board_fkey" FOREIGN KEY ("boardId", "userId")
         REFERENCES "artifactBoards" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactBoardFrames_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serve the cascade when an artifact is deleted, and "which boards is this artifact on"
  await run(
    transaction,
    `CREATE INDEX "artifactBoardFrames_artifactId" ON "artifactBoardFrames" ("artifactId")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "artifactBoardFrames"');
  await run(transaction, 'DROP TABLE "artifactBoards"');
};
