import type { Optional } from 'sequelize';
import * as v from 'valibot';
import { claudeModel } from './Account';

/*
 * usage: one append-only row per finished response per model. Weekly and all-time numbers are
 * SUMs over this table, so nothing here is ever updated and there is no reset job.
 *
 * Columns
 *   accountId   BIGINT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
 *               (cascade so deleting an account leaves no orphaned rows to sweep)
 *   model       the model family from claudeModel, not the full model id
 *   sessionId   UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE: the SDK session that
 *               produced the response
 *   resultUuid  UUID: the SDK's own id for the result message. Unlike id, it comes from the
 *               source, so a retried write of the same response carries the same value
 *   *Tokens     INTEGER: a single response never nears 2.1 billion, and the pg driver returns
 *               INTEGER as a JS number (BIGINT comes back as a string)
 *   costMicros  INTEGER: cost in millionths of a dollar. Exact integer sums with no float drift;
 *               costUSD * 1_000_000, rounded, at write time
 *   thinkingTokens, webSearchRequests   INTEGER: reported per model on the result message. Check
 *               whether thinkingTokens is already inside outputTokens before summing the two.
 *   durationMs, durationApiMs, ttftMs   INTEGER: whole run, time spent in API calls, and time to
 *               first token. ttftMs is NULL when no token streamed.
 *   numTurns    INTEGER: model round-trips inside the result
 *   terminalReason  TEXT NULL: why the run ended ("completed", "max_turns", ...)
 *   isError     BOOLEAN NOT NULL: the result's is_error flag
 *               The duration, turn and error columns repeat on every model row of one result;
 *               count them once per resultUuid (or from the model row you pick) when aggregating.
 *   createdAt   TIMESTAMPTZ NOT NULL DEFAULT now(). No updatedAt: rows are never edited.
 *
 * Indexes
 *   UNIQUE (resultUuid, model)               a retried write fails instead of double-counting
 *                                            (one result can span several models, one row each)
 *   (sessionId)                              Postgres does not index a foreign key on its own; this
 *                                            serves per-session totals and the cascade delete
 *   (accountId, createdAt)                   serves "this account since the weekly reset"
 *   Add INCLUDE (model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens,
 *   costMicros) to the second index so the weekly sums read the index alone (Postgres 11+).
 *
 * Reading sums: SUM() over INTEGER returns bigint, which the pg driver hands back as a string.
 * Cast in the query (SUM(...)::float8) or Number() the result.
 */

export const UsageSchema = v.object({
  id: v.number(),
  accountId: v.number(),
  model: v.enum(claudeModel),
  sessionId: v.pipe(v.string(), v.uuid()),
  resultUuid: v.pipe(v.string(), v.uuid()),
  inputTokens: v.pipe(v.number(), v.integer(), v.minValue(0)),
  outputTokens: v.pipe(v.number(), v.integer(), v.minValue(0)),
  cacheReadTokens: v.pipe(v.number(), v.integer(), v.minValue(0)),
  cacheCreationTokens: v.pipe(v.number(), v.integer(), v.minValue(0)),
  costMicros: v.pipe(v.number(), v.integer(), v.minValue(0)),
  thinkingTokens: v.pipe(v.number(), v.integer(), v.minValue(0)),
  webSearchRequests: v.pipe(v.number(), v.integer(), v.minValue(0)),
  durationMs: v.pipe(v.number(), v.integer(), v.minValue(0)),
  durationApiMs: v.pipe(v.number(), v.integer(), v.minValue(0)),
  ttftMs: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
  numTurns: v.pipe(v.number(), v.integer(), v.minValue(0)),
  terminalReason: v.nullable(v.string()),
  isError: v.boolean(),
  createdAt: v.date(),
});

export type UsageAttributes = v.InferOutput<typeof UsageSchema>;

export type UsageCreationAttributes = Optional<UsageAttributes, 'id' | 'createdAt'>;
