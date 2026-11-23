import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Artifact frames (shared/validation/Artifact.ts, modules/artifacts/): one artifact becomes one
 * canvas of labelled frames. A frame's page moves off the artifact and its versions into
 * revisions; the boards of 122 become artifacts.
 *
 *  - artifactFrames: one row per frame, layout only: `x` and `y` (any finite number), `width` (320
 *    to 10000 px; a frame has no height, the client measures the page) and `position` (its order,
 *    from 0, never reused: a removed frame keeps its row, since its revisions and marks do). A move
 *    or width change updates the row and makes no version.
 *  - artifactFrameRevisions: one row per frame per version in which that frame changed: its
 *    `label` (1 to 200), `kind` and `content` (at most 2 MB), or `removed` with the kind and
 *    content null. Frame F at version N is F's newest revision with version <= N; it is absent at N
 *    when it has none or that revision is a removal.
 *  - artifacts: `kind` goes (each frame has its own); `archivedAt` is added, null for a live
 *    artifact. An archived artifact is hidden from the list and still readable by id.
 *  - artifactVersions: `content` goes (it is in the revisions).
 *  - artifactMarks: `frameId` is added, NOT NULL; a mark stays pinned to its version and its frame.
 *
 * The data move, in the up:
 *  1. Every artifact gets one frame (label = its title, x 0, y 0, width 1280, position 0) and one
 *     revision per version, holding that version's content and the artifact's kind. Its marks
 *     get that frame.
 *  2. Every board becomes a new artifact whose id is the board's id (so /artifacts/boards/<id>
 *     links resolve): title, project, makers and times from the board, version 1, one frame per
 *     board frame ordered by x, keeping its x, y and width (a width under 320 becomes 320). Each
 *     frame's label is its member artifact's title; its content and kind are the member's latest
 *     version. The Chief Architect decided that member artifacts are not merged: each is archived
 *     (`archivedAt` = the time of the migration) with its rows, versions and marks kept.
 *     A board with no frame gets one markdown frame labelled with the board's title and holding
 *     "(empty board)", so an artifact always has a frame.
 *  3. artifactBoardFrames and artifactBoards are dropped.
 *
 * Every key carries userId (as in 121 and 122), so the database refuses a row across users.
 *
 * The down restores the schema of 122 and keeps what it can: each artifact's kind and each
 * version's content come from the artifact's first present frame (an artifact with none gets 'html'
 * and ''), and the boards are not recreated. It loses every other frame, every frame's layout and
 * label, and the revisions; an archived artifact is listed again.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  // BETWEEN refuses NaN and the infinities, which sort above every number
  await run(
    transaction,
    `CREATE TABLE "artifactFrames" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "x" DOUBLE PRECISION NOT NULL,
       "y" DOUBLE PRECISION NOT NULL,
       "width" DOUBLE PRECISION NOT NULL,
       "position" INTEGER NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifactFrames_id_artifactId_key" UNIQUE ("id", "artifactId"),
       CONSTRAINT "artifactFrames_position_key" UNIQUE ("artifactId", "position"),
       CONSTRAINT "artifactFrames_x_check" CHECK ("x" BETWEEN -1e300 AND 1e300),
       CONSTRAINT "artifactFrames_y_check" CHECK ("y" BETWEEN -1e300 AND 1e300),
       CONSTRAINT "artifactFrames_width_check" CHECK ("width" BETWEEN 320 AND 10000),
       CONSTRAINT "artifactFrames_position_check" CHECK ("position" >= 0),
       CONSTRAINT "artifactFrames_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );

  await run(
    transaction,
    `CREATE TABLE "artifactFrameRevisions" (
       "frameId" UUID NOT NULL,
       "version" INTEGER NOT NULL,
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "label" TEXT NOT NULL,
       "kind" TEXT,
       "content" TEXT,
       "removed" BOOLEAN NOT NULL DEFAULT false,
       PRIMARY KEY ("frameId", "version"),
       CONSTRAINT "artifactFrameRevisions_label_check" CHECK (char_length("label") BETWEEN 1 AND 200),
       CONSTRAINT "artifactFrameRevisions_kind_check" CHECK ("kind" IN ('html', 'markdown')),
       CONSTRAINT "artifactFrameRevisions_content_check" CHECK (octet_length("content") <= 2097152),
       CONSTRAINT "artifactFrameRevisions_removed_check" CHECK (
         "removed" = ("kind" IS NULL AND "content" IS NULL)
         AND ("removed" OR ("kind" IS NOT NULL AND "content" IS NOT NULL))),
       CONSTRAINT "artifactFrameRevisions_frame_fkey" FOREIGN KEY ("frameId", "artifactId")
         REFERENCES "artifactFrames" ("id", "artifactId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactFrameRevisions_version_fkey" FOREIGN KEY ("artifactId", "version")
         REFERENCES "artifactVersions" ("artifactId", "version") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactFrameRevisions_user_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
     )`,
  );
  // serves the cascade from a version, and "the revisions of this artifact at or before N"
  await run(
    transaction,
    `CREATE INDEX "artifactFrameRevisions_artifactId_version"
       ON "artifactFrameRevisions" ("artifactId", "version")`,
  );

  // 1. every existing artifact: one frame, one revision per version, its marks on the frame
  await run(
    transaction,
    `INSERT INTO "artifactFrames" ("artifactId", "userId", "x", "y", "width", "position")
     SELECT "id", "userId", 0, 0, 1280, 0 FROM "artifacts"`,
  );
  await run(
    transaction,
    `INSERT INTO "artifactFrameRevisions"
       ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
     SELECT f."id", v."version", a."id", a."userId", a."title", a."kind", v."content"
       FROM "artifacts" a
       JOIN "artifactFrames" f ON f."artifactId" = a."id"
       JOIN "artifactVersions" v ON v."artifactId" = a."id"`,
  );
  await run(transaction, `ALTER TABLE "artifactMarks" ADD COLUMN "frameId" UUID`);
  await run(
    transaction,
    `UPDATE "artifactMarks" m SET "frameId" = f."id"
       FROM "artifactFrames" f WHERE f."artifactId" = m."artifactId"`,
  );
  await run(transaction, `ALTER TABLE "artifactMarks" ALTER COLUMN "frameId" SET NOT NULL`);
  await run(
    transaction,
    `ALTER TABLE "artifactMarks" ADD CONSTRAINT "artifactMarks_frame_fkey"
       FOREIGN KEY ("frameId", "artifactId") REFERENCES "artifactFrames" ("id", "artifactId")
       ON DELETE CASCADE ON UPDATE CASCADE`,
  );
  await run(transaction, `CREATE INDEX "artifactMarks_frameId" ON "artifactMarks" ("frameId")`);

  // the content and kind now live in the revisions
  await run(transaction, `ALTER TABLE "artifactVersions" DROP COLUMN "content"`);
  await run(transaction, `ALTER TABLE "artifacts" DROP COLUMN "kind"`);
  await run(
    transaction,
    `ALTER TABLE "artifacts" ADD COLUMN "archivedAt" TIMESTAMP WITH TIME ZONE`,
  );

  // 2. every board becomes an artifact with the board's id. The members are archived first, so the
  // new artifacts (whose ids are board ids) are never mistaken for them.
  await run(
    transaction,
    `UPDATE "artifacts" SET "archivedAt" = now()
       WHERE "id" IN (SELECT "artifactId" FROM "artifactBoardFrames")`,
  );
  await run(
    transaction,
    `INSERT INTO "artifacts"
       ("id", "userId", "projectId", "title", "createdBySessionId", "createdByAgentId",
        "latestVersion", "createdAt", "updatedAt")
     SELECT "id", "userId", "projectId", "title", "createdBySessionId", "createdByAgentId",
            1, "createdAt", "updatedAt"
       FROM "artifactBoards"`,
  );
  await run(
    transaction,
    `INSERT INTO "artifactVersions"
       ("artifactId", "version", "userId", "sessionId", "agentId", "createdAt")
     SELECT "id", 1, "userId", "createdBySessionId", "createdByAgentId", "createdAt"
       FROM "artifactBoards"`,
  );
  // the member's frame (made in step 1) holds its latest version's kind and content
  await run(
    transaction,
    `WITH "placed" AS (
       SELECT bf."boardId", bf."userId", bf."x", bf."y", bf."width", member."title" AS "label",
              revision."kind", revision."content",
              row_number() OVER (
                PARTITION BY bf."boardId" ORDER BY bf."x", bf."y", bf."artifactId") - 1 AS "position",
              gen_random_uuid() AS "frameId"
         FROM "artifactBoardFrames" bf
         JOIN "artifacts" member ON member."id" = bf."artifactId"
         JOIN "artifactFrames" memberFrame ON memberFrame."artifactId" = member."id"
         JOIN "artifactFrameRevisions" revision
           ON revision."frameId" = memberFrame."id" AND revision."version" = member."latestVersion"
     ), "frames" AS (
       INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "x", "y", "width", "position")
       SELECT "frameId", "boardId", "userId", "x", "y", GREATEST("width", 320), "position"
         FROM "placed"
       RETURNING "id"
     )
     INSERT INTO "artifactFrameRevisions"
       ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
     SELECT "frameId", 1, "boardId", "userId", "label", "kind", "content" FROM "placed"`,
  );

  // a board with no frame still gets one, so an artifact always has a frame: markdown, labelled with
  // the board's title
  await run(
    transaction,
    `WITH "empty" AS (
       SELECT b."id" AS "boardId", b."userId", b."title", gen_random_uuid() AS "frameId"
         FROM "artifactBoards" b
        WHERE NOT EXISTS (SELECT 1 FROM "artifactBoardFrames" bf WHERE bf."boardId" = b."id")
     ), "frames" AS (
       INSERT INTO "artifactFrames" ("id", "artifactId", "userId", "x", "y", "width", "position")
       SELECT "frameId", "boardId", "userId", 0, 0, 1280, 0 FROM "empty"
       RETURNING "id"
     )
     INSERT INTO "artifactFrameRevisions"
       ("frameId", "version", "artifactId", "userId", "label", "kind", "content")
     SELECT "frameId", 1, "boardId", "userId", "title", 'markdown', '(empty board)' FROM "empty"`,
  );

  // 3. the boards are artifacts now
  await run(transaction, `DROP TABLE "artifactBoardFrames"`);
  await run(transaction, `DROP TABLE "artifactBoards"`);
};

export const down = async (transaction: Transaction): Promise<void> => {
  // the schema of 121 and 122: kind and content come back from each artifact's first present frame
  await run(transaction, `ALTER TABLE "artifactVersions" ADD COLUMN "content" TEXT`);
  await run(
    transaction,
    `UPDATE "artifactVersions" v SET "content" = COALESCE((
       SELECT r."content" FROM "artifactFrames" f
         JOIN LATERAL (
           SELECT "content", "removed" FROM "artifactFrameRevisions"
            WHERE "frameId" = f."id" AND "version" <= v."version"
            ORDER BY "version" DESC LIMIT 1) r ON NOT r."removed"
        WHERE f."artifactId" = v."artifactId"
        ORDER BY f."position" LIMIT 1), '')`,
  );
  await run(transaction, `ALTER TABLE "artifactVersions" ALTER COLUMN "content" SET NOT NULL`);
  await run(
    transaction,
    `ALTER TABLE "artifactVersions" ADD CONSTRAINT "artifactVersions_content_check"
       CHECK (octet_length("content") <= 2097152)`,
  );
  await run(transaction, `ALTER TABLE "artifacts" ADD COLUMN "kind" TEXT`);
  await run(
    transaction,
    `UPDATE "artifacts" a SET "kind" = COALESCE((
       SELECT r."kind" FROM "artifactFrames" f
         JOIN LATERAL (
           SELECT "kind", "removed" FROM "artifactFrameRevisions"
            WHERE "frameId" = f."id" AND "version" <= a."latestVersion"
            ORDER BY "version" DESC LIMIT 1) r ON NOT r."removed"
        WHERE f."artifactId" = a."id"
        ORDER BY f."position" LIMIT 1), 'html')`,
  );
  await run(transaction, `ALTER TABLE "artifacts" ALTER COLUMN "kind" SET NOT NULL`);
  await run(
    transaction,
    `ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_kind_check"
       CHECK ("kind" IN ('html', 'markdown'))`,
  );
  await run(transaction, `ALTER TABLE "artifacts" DROP COLUMN "archivedAt"`);

  await run(transaction, `ALTER TABLE "artifactMarks" DROP COLUMN "frameId"`);
  await run(transaction, `DROP TABLE "artifactFrameRevisions"`);
  await run(transaction, `DROP TABLE "artifactFrames"`);

  // 122's tables, empty: the boards are not recreated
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
  await run(
    transaction,
    `CREATE INDEX "artifactBoards_userId_updatedAt" ON "artifactBoards" ("userId", "updatedAt" DESC)`,
  );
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
  await run(
    transaction,
    `CREATE INDEX "artifactBoardFrames_artifactId" ON "artifactBoardFrames" ("artifactId")`,
  );
};
