import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Resource use history (modules/resourceUsage, shared/validation/ResourceUsage.ts): one row per
 * series per minute, what the Usage page's Machine tab draws its chart from. Only a table is added;
 * no existing row is read, rewritten or removed.
 *
 *  - minute is the start of the minute the row averages. scope is what a row measures: 'session' (a
 *    session's process tree; subjectId its id), 'service' (a service container; subjectId its
 *    instance's id) or 'machine' (the whole host, subjectId ''; one such row exists for every minute
 *    the sampler ran, which is how a gap in the history is told from a minute of nothing running).
 *  - userId and projectId are the owner and project the series belonged to when it was read. Both
 *    are null on a machine row, and projectId on a session with no project. Deleting the user or the
 *    project deletes its history (the foreign keys). The minute, scope and subject are the key, so a
 *    minute the hub wrote twice (a restart inside it) merges into one row.
 *  - title, agentName, service and version keep how the series was named, so history stays readable
 *    after a session or service is gone.
 *  - cpuCores and memoryBytes are averages over the minute's `samples` readings, memoryPeakBytes the
 *    highest reading. On a machine row they are null when /proc could not be read that minute, and
 *    capacityCores and capacityMemoryBytes (the host's CPUs and memory) are set instead of the
 *    session and service columns being used; on any other row they are null.
 *  - the sampler deletes rows older than 7 days.
 *
 * The down drops the table, with its history.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `CREATE TABLE "resourceSamples" (
       "minute" TIMESTAMP WITH TIME ZONE NOT NULL,
       "scope" TEXT NOT NULL CHECK ("scope" IN ('session', 'service', 'machine')),
       "subjectId" TEXT NOT NULL,
       "userId" BIGINT,
       "projectId" BIGINT,
       "title" TEXT,
       "agentName" TEXT,
       "service" TEXT,
       "version" TEXT,
       "cpuCores" DOUBLE PRECISION CHECK ("cpuCores" >= 0),
       "memoryBytes" BIGINT CHECK ("memoryBytes" >= 0),
       "memoryPeakBytes" BIGINT CHECK ("memoryPeakBytes" >= 0),
       "capacityCores" INTEGER CHECK ("capacityCores" > 0),
       "capacityMemoryBytes" BIGINT CHECK ("capacityMemoryBytes" > 0),
       "samples" INTEGER NOT NULL CHECK ("samples" >= 1),
       PRIMARY KEY ("minute", "scope", "subjectId"),
       CONSTRAINT "resourceSamples_user_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "resourceSamples_project_fkey" FOREIGN KEY ("projectId") REFERENCES "projects" ("id")
         ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "resourceSamples_machine_check" CHECK (
         "scope" <> 'machine'
         OR ("subjectId" = '' AND "userId" IS NULL AND "projectId" IS NULL
             AND ("cpuCores" IS NULL) = ("memoryBytes" IS NULL)
             AND ("memoryBytes" IS NULL) = ("memoryPeakBytes" IS NULL)
             AND ("capacityCores" IS NULL) = ("capacityMemoryBytes" IS NULL))
       ),
       CONSTRAINT "resourceSamples_series_check" CHECK (
         "scope" = 'machine'
         OR ("subjectId" <> '' AND "userId" IS NOT NULL AND "cpuCores" IS NOT NULL
             AND "memoryBytes" IS NOT NULL AND "memoryPeakBytes" IS NOT NULL
             AND "capacityCores" IS NULL AND "capacityMemoryBytes" IS NULL)
       ),
       CONSTRAINT "resourceSamples_service_project_check" CHECK (
         "scope" <> 'service' OR "projectId" IS NOT NULL
       )
     )`,
    { transaction },
  );
  // a project's history over a range, and the cascade from projects
  await sequelize.query(
    `CREATE INDEX "resourceSamples_projectId_minute" ON "resourceSamples" ("projectId", "minute")
       WHERE "projectId" IS NOT NULL`,
    { transaction },
  );
  // the history of a user's sessions with no project, and the cascade from users
  await sequelize.query(
    'CREATE INDEX "resourceSamples_userId_minute" ON "resourceSamples" ("userId", "minute")',
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query('DROP TABLE "resourceSamples"', { transaction });
};
