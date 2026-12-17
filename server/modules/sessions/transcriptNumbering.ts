import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { itemsCte, TRANSCRIPT_TYPES_SQL } from './transcriptSql';

export const ENTRY_NUMBERING_VERSION = 1;

const TRANSCRIPT_ROWS = `"sessionId" = $1 AND "subpath" = '' AND "type" IN ${TRANSCRIPT_TYPES_SQL}`;

const uncountedBy = (versionBind: string): string =>
  `"entryCountVersion" IS DISTINCT FROM ${versionBind}`;

const HAS_UNCOUNTED_SQL = `SELECT EXISTS (
  SELECT 1 FROM "sessionMessages" WHERE ${TRANSCRIPT_ROWS} AND ${uncountedBy('$2')}
) AS "uncounted"`;

const HAS_STALE_SQL = `SELECT EXISTS (
  SELECT 1 FROM "sessionMessages"
  WHERE ${TRANSCRIPT_ROWS} AND "entryCountVersion" IS NOT NULL AND "entryCountVersion" <> $2
) AS "stale"`;

const COUNT_SQL = `
WITH ${itemsCte(uncountedBy('$3'), 'storedAndBatch')}, "newUses" AS (
  INSERT INTO "sessionToolUses" ("sessionId", "toolId", "name", "startedAt")
  SELECT $1, "toolId", "name", "timestamp" FROM "batchUses"
  ON CONFLICT DO NOTHING
), "counts" AS (
  SELECT "id", count(*) AS "entries" FROM "items" GROUP BY "id"
)
UPDATE "sessionMessages" AS "message"
SET "entryCount" = COALESCE("counts"."entries", 0), "entryCountVersion" = $3
FROM (
  SELECT "id" FROM "sessionMessages" WHERE ${TRANSCRIPT_ROWS} AND ${uncountedBy('$3')}
) AS "uncounted"
LEFT JOIN "counts" ON "counts"."id" = "uncounted"."id"
WHERE "message"."id" = "uncounted"."id"`;

interface Flag {
  uncounted?: boolean;
  stale?: boolean;
}

const hasFlag = async (
  sql: string,
  sessionId: string,
  key: keyof Flag,
  transaction?: Transaction,
): Promise<boolean> => {
  const [row] = await sequelize.query<Flag>(sql, {
    bind: [sessionId, ENTRY_NUMBERING_VERSION],
    type: QueryTypes.SELECT,
    ...(transaction === undefined ? {} : { transaction }),
  });
  return row?.[key] === true;
};

export const numberTranscript = async (sessionId: string, redactorReach: number): Promise<void> => {
  if (!(await hasFlag(HAS_UNCOUNTED_SQL, sessionId, 'uncounted'))) return;
  await sequelize.transaction(async (transaction) => {
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', {
      bind: [sessionId],
      transaction,
    });
    if (await hasFlag(HAS_STALE_SQL, sessionId, 'stale', transaction)) {
      await sequelize.query('DELETE FROM "sessionToolUses" WHERE "sessionId" = $1', {
        bind: [sessionId],
        transaction,
      });
    }
    await sequelize.query(COUNT_SQL, {
      bind: [sessionId, redactorReach, ENTRY_NUMBERING_VERSION],
      transaction,
    });
  });
};
