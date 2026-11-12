import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import { ModelCallSummaryQuerySchema } from '../../../shared/validation/ModelCall';
import type {
  ModelCallSummary,
  modelCallOutcome,
  modelCallPurpose,
} from '../../../shared/validation/ModelCall';

/*
 * The usage record of the hub's own model calls (migration 21): one row written per call, and the
 * per-user summary a client reads. Rows are written with SQL, read with SQL, and always scoped by
 * the caller's userId.
 */

export interface ModelCallRow {
  purpose: (typeof modelCallPurpose)[keyof typeof modelCallPurpose];
  userId: number;
  agentId: number | null;
  sessionId: string | null;
  model: string;
  outcome: (typeof modelCallOutcome)[number];
  timeoutMs: number;
  latencyMs: number;
  inputTokens: number | null;
  cacheWriteTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
  estimatedUsd: number | null;
  ruleCount: number;
  pickedRuleIds: Array<number>;
  injectedRuleIds: Array<number>;
  // the RELEVANCE notes the agent had in its audience, and the note ids picked and injected
  noteCount: number;
  pickedNoteIds: Array<number>;
  injectedNoteIds: Array<number>;
}

// Writes the row; throws when the insert fails, which the caller logs (a usage row never fails
// the work it describes).
export const recordModelCall = async (row: ModelCallRow): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "sessionId", "model", "outcome",
       "timeoutMs", "latencyMs", "inputTokens", "cacheWriteTokens", "cacheReadTokens",
       "outputTokens", "estimatedUsd", "ruleCount", "pickedRuleIds", "injectedRuleIds",
       "noteCount", "pickedNoteIds", "injectedNoteIds")
     VALUES ($1, $2, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::bigint[],
       $16::bigint[], $17, $18::bigint[], $19::bigint[])`,
    {
      bind: [
        row.purpose,
        row.userId,
        row.agentId,
        row.sessionId,
        row.model,
        row.outcome,
        row.timeoutMs,
        row.latencyMs,
        row.inputTokens,
        row.cacheWriteTokens,
        row.cacheReadTokens,
        row.outputTokens,
        row.estimatedUsd,
        row.ruleCount,
        row.pickedRuleIds,
        row.injectedRuleIds,
        row.noteCount,
        row.pickedNoteIds,
        row.injectedNoteIds,
      ],
      type: QueryTypes.INSERT,
    },
  );
};

// What Postgres returns: counts and sums of bigint and numeric come back as strings.
interface SummaryRow {
  calls: string;
  ok: string;
  timeout: string;
  error: string;
  input: string;
  cacheWrite: string;
  cacheRead: string;
  output: string;
  estimatedUsd: string | null;
  averageLatency: string | null;
  p95Latency: number | null;
  picksPerCall: string | null;
  emptyPickRate: string | null;
  caps: Array<number> | null;
}

const numberOrNull = (value: string | number | null): number | null =>
  value === null ? null : Number(value);

// The user's calls of one purpose, since a date or ever. Invalid input throws ValiError.
export const summarizeModelCalls = async (
  userId: number,
  input: unknown,
): Promise<ModelCallSummary> => {
  const { purpose, since } = v.parse(ModelCallSummaryQuerySchema, input);
  const [row] = await sequelize.query<SummaryRow>(
    `SELECT count(*) AS "calls",
       count(*) FILTER (WHERE "outcome" = 'ok') AS "ok",
       count(*) FILTER (WHERE "outcome" = 'timeout') AS "timeout",
       count(*) FILTER (WHERE "outcome" = 'error') AS "error",
       COALESCE(sum("inputTokens"), 0) AS "input",
       COALESCE(sum("cacheWriteTokens"), 0) AS "cacheWrite",
       COALESCE(sum("cacheReadTokens"), 0) AS "cacheRead",
       COALESCE(sum("outputTokens"), 0) AS "output",
       sum("estimatedUsd") AS "estimatedUsd",
       avg("latencyMs") AS "averageLatency",
       percentile_cont(0.95) WITHIN GROUP (ORDER BY "latencyMs") AS "p95Latency",
       avg(cardinality("pickedRuleIds")) FILTER (WHERE "outcome" = 'ok') AS "picksPerCall",
       avg(CASE WHEN cardinality("pickedRuleIds") = 0 THEN 1.0 ELSE 0.0 END)
         FILTER (WHERE "outcome" = 'ok') AS "emptyPickRate",
       array_agg(DISTINCT "timeoutMs" ORDER BY "timeoutMs") AS "caps"
     FROM "modelCalls"
     WHERE "userId" = $1 AND "purpose" = $2 AND ($3::timestamptz IS NULL OR "createdAt" >= $3)`,
    { bind: [userId, purpose, since ?? null], type: QueryTypes.SELECT },
  );
  if (row === undefined) throw new Error('An aggregate query returned no row');
  const calls = Number(row.calls);
  const timeout = Number(row.timeout);
  return {
    purpose,
    since: since === undefined ? null : since.toISOString(),
    calls,
    outcomes: { ok: Number(row.ok), timeout, error: Number(row.error) },
    timeoutRate: calls === 0 ? null : timeout / calls,
    tokens: {
      input: Number(row.input),
      cacheWrite: Number(row.cacheWrite),
      cacheRead: Number(row.cacheRead),
      output: Number(row.output),
    },
    estimatedUsd: numberOrNull(row.estimatedUsd),
    latencyMs: {
      average: numberOrNull(row.averageLatency),
      p95: numberOrNull(row.p95Latency),
    },
    picksPerCall: numberOrNull(row.picksPerCall),
    emptyPickRate: numberOrNull(row.emptyPickRate),
    timeoutCapsMs: (row.caps ?? []).map(Number),
  };
};
