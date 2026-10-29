import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * One row per API request a session's main conversation made (modules/claude/requestLog.ts), with
 * that request's own token counts, and the cache-miss setting the detector reads.
 *
 * The usage table keeps per-run sums, which cannot show which request of a run missed the prompt
 * cache or by how much. These rows are read from the same stream the hub already reads for the
 * context size: one per model step, written when the step's final counts arrive.
 *
 * Size: a run makes one request per model step, so a run of 50 tool calls writes about 50 rows and
 * a long agent run a few hundred. Each row is a uuid pair, a short model id and version, and a
 * dozen integers, about 250 bytes with its two index entries, so even 100,000 rows are about 25 MB.
 * They are deleted with their session; at that size no retention job is needed.
 *
 * runId names the run the request belonged to (minted by startTurn, one per run), requestIndex is
 * its place in that run from 0; the pair is unique. model is the id the API reported for the
 * request, cliVersion what the CLI process said it was (its init message), null when it did not
 * say. The two cacheCreation*Tokens split cacheCreationTokens by time to live and are null when
 * the stream did not carry the split.
 *
 * The detector's verdict (shared/validation/SessionRequest.ts): missTokens is how many tokens the
 * previous request on the same model had cached that this one did not read, null with nothing to
 * compare against; missExpected names why a miss is expected here; missAlarm is a miss above the
 * cacheMissTokens setting that nothing explains.
 *
 * The ("sessionId", "id") index serves the detector's "the session's latest request on this model"
 * and the route's pages. Within one session id order is time order: one run at a time writes a
 * session's rows, in stream order. It also covers the foreign key's cascade.
 *
 * cacheMissTokens joins the hub's settings row (migration 24): null, so the environment variable or
 * the default applies.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "sessionRequests" (
       "id" BIGSERIAL PRIMARY KEY,
       "sessionId" UUID NOT NULL REFERENCES "sessions" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       "runId" UUID NOT NULL,
       "requestIndex" INTEGER NOT NULL CHECK ("requestIndex" >= 0),
       "model" TEXT NOT NULL,
       "cliVersion" TEXT,
       "inputTokens" INTEGER NOT NULL,
       "outputTokens" INTEGER NOT NULL,
       "cacheReadTokens" INTEGER NOT NULL,
       "cacheCreationTokens" INTEGER NOT NULL,
       "cacheCreation5mTokens" INTEGER,
       "cacheCreation1hTokens" INTEGER,
       "missTokens" INTEGER,
       "missExpected" TEXT CHECK ("missExpected" IN
         ('firstRequest', 'modelChanged', 'cacheExpired', 'cliChanged', 'compacted')),
       "missAlarm" BOOLEAN NOT NULL DEFAULT false,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "sessionRequests_run_request_key" UNIQUE ("runId", "requestIndex")
     )`,
    { transaction },
  );
  await sequelize.query(
    `CREATE INDEX "sessionRequests_sessionId_id" ON "sessionRequests" ("sessionId", "id")`,
    { transaction },
  );
  await sequelize.query(`ALTER TABLE "hubSettings" ADD COLUMN "cacheMissTokens" INTEGER`, {
    transaction,
  });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(`ALTER TABLE "hubSettings" DROP COLUMN "cacheMissTokens"`, {
    transaction,
  });
  await sequelize.query('DROP TABLE "sessionRequests"', { transaction });
};
