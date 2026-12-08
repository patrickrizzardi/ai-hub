import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The browser driver's log (server/modules/browserDriver/): one row per drive, written by the hub.
 *  - sessionId: the session whose agent drove; cleared when the session is deleted. projectId and
 *    the pull request's number and head SHA are what the agent gave when it started the drive, all
 *    optional.
 *  - status: open while the browser is up, finished when the hub finalised the recording,
 *    abandoned when the hub stopped while it was open (the boot marks it), failed when finalising
 *    could not store a recording.
 *  - routes: the pages the browser visited, in order, as [{route, at}], captured from the browser's
 *    own navigation events, never reported by the agent.
 *  - artifactId: the proof artifact the recording was stored as; cleared when that artifact is
 *    deleted (storing a proof for a new head SHA of a pull request deletes the proofs of its other heads).
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "browserDrives" (
       "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
       "userId" BIGINT NOT NULL,
       "sessionId" UUID,
       "projectId" BIGINT,
       "prNumber" INTEGER,
       "prHeadSha" TEXT,
       "status" TEXT NOT NULL DEFAULT 'open',
       "endReason" TEXT,
       "routes" JSONB NOT NULL DEFAULT '[]',
       "artifactId" UUID,
       "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "endedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "browserDrives_status_check" CHECK (
         "status" IN ('open', 'finished', 'abandoned', 'failed')),
       CONSTRAINT "browserDrives_open_check" CHECK (("status" = 'open') = ("endedAt" IS NULL)),
       CONSTRAINT "browserDrives_routes_check" CHECK (jsonb_typeof("routes") = 'array'),
       CONSTRAINT "browserDrives_prNumber_check" CHECK ("prNumber" IS NULL OR "prNumber" >= 1),
       CONSTRAINT "browserDrives_prHeadSha_check" CHECK (
         "prHeadSha" IS NULL OR "prHeadSha" ~ '^[0-9a-f]{7,64}$'),
       CONSTRAINT "browserDrives_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "browserDrives_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE SET NULL ("sessionId") ON UPDATE CASCADE,
       CONSTRAINT "browserDrives_project_fkey" FOREIGN KEY ("projectId", "userId")
         REFERENCES "projects" ("id", "userId") ON DELETE SET NULL ("projectId") ON UPDATE CASCADE,
       CONSTRAINT "browserDrives_artifact_fkey" FOREIGN KEY ("artifactId", "userId")
         REFERENCES "artifacts" ("id", "userId") ON DELETE SET NULL ("artifactId") ON UPDATE CASCADE
     )`,
  );
  await run(
    transaction,
    `CREATE INDEX "browserDrives_sessionId" ON "browserDrives" ("sessionId")
       WHERE "sessionId" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "browserDrives_prNumber" ON "browserDrives" ("prNumber")
       WHERE "prNumber" IS NOT NULL`,
  );
  await run(
    transaction,
    `CREATE INDEX "browserDrives_open" ON "browserDrives" ("startedAt") WHERE "status" = 'open'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "browserDrives"`);
};
