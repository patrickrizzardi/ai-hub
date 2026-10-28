import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { claudeModel } from './Claude';

/*
 * usage: one append-only row per finished response per model. Weekly and all-time numbers are
 * SUMs over this table, so rows are never updated and there is no reset job.
 *
 * model         the model family from claudeModel, not the full model id
 * resultUuid    the SDK's own id for the result message, so a retried write of the same response
 *               carries the same value and the (resultUuid, model) unique key rejects it
 * *Tokens       INTEGER: a single response never nears 2.1 billion
 * costMicros    cost in millionths of a dollar (costUSD * 1_000_000, rounded): integer sums are
 *               exact, with no float drift. Divide by 1_000_000 when reading.
 * thinkingTokens  reported separately by the SDK; check whether it is already inside outputTokens
 *               before adding the two
 * durationMs, durationApiMs, ttftMs, numTurns, terminalReason, isError
 *               describe the whole result, so they repeat on every model row of it; count them
 *               once per resultUuid when aggregating
 *
 * The (accountId, createdAt) index INCLUDEs the token and cost columns, so a weekly sum for one
 * account reads the index alone.
 */

export const UsageSchema = v.object({
  id: v.number(),
  accountId: v.number(),
  sessionId: v.pipe(v.string(), v.uuid()),
  model: v.enum(claudeModel),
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

export type UsageCreationAttributes = Optional<
  UsageAttributes,
  'id' | 'ttftMs' | 'terminalReason' | 'createdAt'
>;
