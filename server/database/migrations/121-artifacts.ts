import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Artifacts (shared/validation/Artifact.ts, modules/artifacts/): an HTML or markdown mockup an
 * agent made, kept in the database (never in a project folder), with every version it has had and
 * the marks the owner drew on it. Only tables are added; no existing row is read or changed.
 *
 *  - artifacts: one row per artifact. `userId` is the owner (every agent of the user reads and
 *    updates it). `projectId` is the project it was filed under, null for none; deleting the project
 *    keeps the artifact and clears it. `createdBySessionId` and `createdByAgentId` say who made it
 *    and are cleared when that session or agent is deleted. `latestVersion` is the number of the
 *    newest row in artifactVersions, raised by the module in the transaction that inserts it.
 *  - artifactVersions: one row per version, 1, 2, ...; an update inserts the next one and never
 *    overwrites. `sessionId` and `agentId` are who wrote that version (cleared like the above).
 *    The content is at most 2 MB (2097152 bytes), checked here as well as where it enters.
 *  - artifactMarks: what the owner drew on one version: `shape` (type circle, arrow, freehand or
 *    pin, and its points in the artifact document's pixel coordinates), a comment, and the element
 *    under it (selector, and a text snippet of at most 200 characters). `number` counts a mark
 *    within its artifact (the "Mark 3" the agent reads) and is never reused. A mark is unsent until
 *    the owner's next chat message to a session takes it: `sentAt` and `sentSessionId` (cleared if
 *    that session is deleted) are set together by the module. A version's deletion takes its marks.
 *
 * Every key to an owned row carries userId, so the database refuses a row across users. Deleting a
 * user deletes their artifacts, with the versions and marks. The down drops the three tables and
 * with them every artifact.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "artifacts" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "userId" BIGINT NOT NULL,
       "projectId" BIGINT,
       "title" TEXT NOT NULL,
       "kind" TEXT NOT NULL,
       "createdBySessionId" UUID,
       "createdByAgentId" BIGINT,
       "latestVersion" INTEGER NOT NULL DEFAULT 1,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "artifacts_id_userId_key" UNIQUE ("id", "userId"),
       CONSTRAINT "artifacts_kind_check" CHECK ("kind" IN ('html', 'markdown')),
       CONSTRAINT "artifacts_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
       CONSTRAINT "artifacts_latestVersion_check" CHECK ("latestVersion" >= 1),
       CONSTRAINT "artifacts_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifacts_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE,
       CONSTRAINT "artifacts_session_fkey" FOREIGN KEY ("createdBySessionId", "userId")
         REFERENCES "sessions" ("id", "userId")
         ON DELETE SET NULL ("createdBySessionId") ON UPDATE CASCADE,
       CONSTRAINT "artifacts_agent_fkey" FOREIGN KEY ("createdByAgentId", "userId")
         REFERENCES "agents" ("id", "userId")
         ON DELETE SET NULL ("createdByAgentId") ON UPDATE CASCADE
     )`,
  );
  // the owner's list, newest edit first, by project; also the cascade from users
  await run(
    transaction,
    `CREATE INDEX "artifacts_userId_updatedAt" ON "artifacts" ("userId", "updatedAt" DESC)`,
  );
  // serve the SET NULL when a project, session or agent is deleted
  await run(
    transaction,
    `CREATE INDEX "artifacts_projectId" ON "artifacts" ("projectId") WHERE "projectId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifacts_createdBySessionId" ON "artifacts" ("createdBySessionId")
       WHERE "createdBySessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifacts_createdByAgentId" ON "artifacts" ("createdByAgentId")
       WHERE "createdByAgentId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "artifactVersions" (
       "artifactId" UUID NOT NULL,
       "version" INTEGER NOT NULL,
       "userId" BIGINT NOT NULL,
       "content" TEXT NOT NULL,
       "sessionId" UUID,
       "agentId" BIGINT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       PRIMARY KEY ("artifactId", "version"),
       CONSTRAINT "artifactVersions_version_check" CHECK ("version" >= 1),
       CONSTRAINT "artifactVersions_content_check" CHECK (octet_length("content") <= 2097152),
       CONSTRAINT "artifactVersions_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactVersions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "artifactVersions_agent_fkey" FOREIGN KEY ("agentId", "userId")
         REFERENCES "agents" ("id", "userId") ON DELETE SET NULL ("agentId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactVersions_sessionId" ON "artifactVersions" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactVersions_agentId" ON "artifactVersions" ("agentId")
       WHERE "agentId" IS NOT NULL`,
  );

  await run(
    transaction,
    `CREATE TABLE "artifactMarks" (
       "id" BIGSERIAL PRIMARY KEY,
       "artifactId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "number" INTEGER NOT NULL,
       "version" INTEGER NOT NULL,
       "shape" JSONB NOT NULL,
       "comment" TEXT NOT NULL DEFAULT '',
       "elementSelector" TEXT,
       "elementSnippet" TEXT,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "sentAt" TIMESTAMP WITH TIME ZONE,
       "sentSessionId" UUID,
       CONSTRAINT "artifactMarks_number_key" UNIQUE ("artifactId", "number"),
       CONSTRAINT "artifactMarks_number_check" CHECK ("number" >= 1),
       CONSTRAINT "artifactMarks_shape_check" CHECK (
         jsonb_typeof("shape") = 'object'
         AND "shape"->>'type' IN ('circle', 'arrow', 'freehand', 'pin')
         AND jsonb_typeof("shape"->'points') = 'array'
         AND jsonb_array_length("shape"->'points') >= 1),
       CONSTRAINT "artifactMarks_snippet_check" CHECK (char_length("elementSnippet") <= 200),
       CONSTRAINT "artifactMarks_sent_check" CHECK ("sentSessionId" IS NULL OR "sentAt" IS NOT NULL),
       CONSTRAINT "artifactMarks_version_fkey" FOREIGN KEY ("artifactId", "version")
         REFERENCES "artifactVersions" ("artifactId", "version")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactMarks_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "artifactMarks_sentSession_fkey" FOREIGN KEY ("sentSessionId", "userId")
         REFERENCES "sessions" ("id", "userId")
         ON DELETE SET NULL ("sentSessionId") ON UPDATE CASCADE
     )`,
  );
  // "the unsent marks of this artifact", read at every owner message that names it
  await run(
    transaction,
    `CREATE INDEX "artifactMarks_unsent" ON "artifactMarks" ("artifactId", "number")
       WHERE "sentAt" IS NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "artifactMarks_sentSessionId" ON "artifactMarks" ("sentSessionId")
       WHERE "sentSessionId" IS NOT NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "artifactMarks"');
  await run(transaction, 'DROP TABLE "artifactVersions"');
  await run(transaction, 'DROP TABLE "artifacts"');
};
