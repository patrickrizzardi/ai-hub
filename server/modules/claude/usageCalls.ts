import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { modelFamily } from './usage';
import type { ClaudeModel, Counts } from './usage';

/*
 * The API calls a session's transcript holds, for pricing a result's exact share (usageRecompute.ts).
 * Each assistant entry carries the usage the API reported for its call, and one call is stored as
 * several entries (one per content block, each with its own timestamp) that all repeat that usage,
 * so calls are told apart by the message id, within a transcript: the main one and the subagent
 * ones (a non-empty subpath), which the CLI's totals include.
 */

export interface Call {
  subpath: string;
  messageId: string;
  modelId: string;
  family: ClaudeModel;
  // the first and last block's time, ms
  start: number;
  end: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  // every token written to the cache; cacheWrite5m is the part with the 5 minute time to live
  cacheWriteTokens: number;
  cacheWrite5m: number;
  webSearchRequests: number;
}

// Micros per token, which is dollars per million tokens. The repo holds no price table, so these
// are the rates that reproduce the costMicros the CLI stored on every row whose tokens match a
// window of calls exactly: 366 rows, 277 sonnet and 89 opus, each within the 1 micro that rounding
// the running total leaves. A model not listed here, and a 5 minute cache write (the hub pins the
// 1 hour time to live and no stored call has one), have no verified price, and the rows holding
// them are left alone. Re-derive when a model or its price changes.
const PRICES: Record<
  string,
  { input: number; cacheWrite1h: number; cacheRead: number; output: number }
> = {
  'claude-sonnet-5-5': { input: 2, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  'claude-opus-5-5': { input: 4, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
};

const num = (value: unknown): number => (typeof value === 'number' ? value : 0);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

// A synthetic message names no model and spent nothing.
const familyOf = (modelId: string | null): ClaudeModel | null => {
  try {
    return modelFamily(modelId ?? '');
  } catch {
    return null;
  }
};

export const loadCalls = async (
  sessionId: string,
  transaction: Transaction,
): Promise<Array<Call>> => {
  const rows = await sequelize.query<{
    subpath: string;
    messageId: string;
    modelId: string | null;
    first: Date;
    last: Date;
    usage: unknown;
  }>(
    `SELECT "subpath", "payload"->'message'->>'id' AS "messageId",
            "payload"->'message'->>'model' AS "modelId",
            MIN(("payload"->>'timestamp')::timestamptz) AS "first",
            MAX(("payload"->>'timestamp')::timestamptz) AS "last",
            (ARRAY_AGG("payload"->'message'->'usage' ORDER BY "id"))[1] AS "usage"
     FROM "sessionMessages"
     WHERE "sessionId" = :sessionId AND "type" = 'assistant'
       AND "payload"->'message'->'usage' IS NOT NULL
     GROUP BY "subpath", "payload"->'message'->>'id', "payload"->'message'->>'model'`,
    { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
  );
  const calls: Array<Call> = [];
  for (const row of rows) {
    const family = familyOf(row.modelId);
    if (family === null) continue;
    const usage = record(row.usage);
    const cache = record(usage['cache_creation']);
    calls.push({
      subpath: row.subpath,
      messageId: row.messageId,
      modelId: row.modelId ?? '',
      family,
      start: new Date(row.first).getTime(),
      end: new Date(row.last).getTime(),
      inputTokens: num(usage['input_tokens']),
      outputTokens: num(usage['output_tokens']),
      thinkingTokens: num(record(usage['output_tokens_details'])['thinking_tokens']),
      cacheReadTokens: num(usage['cache_read_input_tokens']),
      cacheWriteTokens: num(usage['cache_creation_input_tokens']),
      cacheWrite5m: num(cache['ephemeral_5m_input_tokens']),
      webSearchRequests: num(record(usage['server_tool_use'])['web_search_requests']),
    });
  }
  return calls;
};

// The calls of a result's turn: the ones that ended by the time its row was stored, in the
// `durationMs` before it. A call made by a turn the CLI ran after an earlier result, or by another
// process, falls outside every window it does not belong to.
export const callsInTurn = (
  calls: Array<Call>,
  family: ClaudeModel,
  storedAt: number,
  durationMs: number,
): Array<Call> =>
  calls.filter(
    (c) => c.family === family && c.end <= storedAt + 50 && c.start >= storedAt - durationMs,
  );

export interface Turn {
  model: ClaudeModel;
  storedAt: number;
  durationMs: number;
}

export interface Assignment {
  // the calls of each turn, in the order the turns were given
  windows: Array<Array<Call>>;
  // calls that lie in more than one turn's window: nothing says which of them made the call, so no
  // turn is credited with it
  contested: Set<Call>;
  // calls in no turn's window: spend that no row holds
  unclaimed: Array<Call>;
}

// Which turn each call belongs to. A call credits at most one row: one in two windows is contested,
// and one in none is unclaimed.
export const assignCalls = (calls: Array<Call>, turns: Array<Turn>): Assignment => {
  const windows = turns.map((t) => callsInTurn(calls, t.model, t.storedAt, t.durationMs));
  const seen = new Set<Call>();
  const contested = new Set<Call>();
  for (const call of windows.flat()) {
    if (seen.has(call)) contested.add(call);
    seen.add(call);
  }
  return { windows, contested, unclaimed: calls.filter((c) => !seen.has(c)) };
};

export type Priced = { counts: Counts } | { unpriced: string };

// What the calls add up to as usage-row counters, costed at PRICES.
export const priceCalls = (calls: Array<Call>): Priced => {
  let micros = 0;
  const counts: Counts = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costMicros: 0,
    thinkingTokens: 0,
    webSearchRequests: 0,
  };
  for (const c of calls) {
    const price = PRICES[c.modelId];
    if (price === undefined) return { unpriced: `no verified price for ${c.modelId}` };
    if (c.cacheWrite5m > 0) return { unpriced: 'a 5 minute cache write has no verified price' };
    micros +=
      c.inputTokens * price.input +
      c.cacheWriteTokens * price.cacheWrite1h +
      c.cacheReadTokens * price.cacheRead +
      c.outputTokens * price.output;
    counts.inputTokens += c.inputTokens;
    counts.outputTokens += c.outputTokens;
    counts.cacheReadTokens += c.cacheReadTokens;
    counts.cacheCreationTokens += c.cacheWriteTokens;
    counts.thinkingTokens += c.thinkingTokens;
    counts.webSearchRequests += c.webSearchRequests;
  }
  counts.costMicros = Math.round(micros);
  return { counts };
};
