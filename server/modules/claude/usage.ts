import { QueryTypes } from 'sequelize';
import type { ModelUsage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { sequelize } from '../../database/models';
import Usage from '../../database/models/Usage';
import { claudeModel } from '../../../shared/validation/Claude';
import type { UsageCreationAttributes } from '../../../shared/validation/Usage';

export type ClaudeModel = (typeof claudeModel)[keyof typeof claudeModel];

const families: Array<ClaudeModel> = Object.values(claudeModel);

// Maps a model id ('claude-sonnet-4-6', 'us.anthropic.claude-opus-4-7-v1:0', 'haiku') to its
// family by the family name standing as its own word in the id. An id naming no family, or more
// than one, throws: a usage row filed under a guessed family would be silently wrong.
export const modelFamily = (modelId: string): ClaudeModel => {
  const id = modelId.toLowerCase();
  const matches = families.filter((family) => new RegExp(`(^|[^a-z])${family}([^a-z]|$)`).test(id));
  const [family] = matches;
  if (family === undefined || matches.length > 1) {
    throw new Error(`Model id "${modelId}" does not name exactly one of: ${families.join(', ')}`);
  }
  return family;
};

const counters = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'costMicros',
  'thinkingTokens',
  'webSearchRequests',
] as const;

type Counts = Record<(typeof counters)[number], number>;

const zero = (): Counts => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costMicros: 0,
  thinkingTokens: 0,
  webSearchRequests: 0,
});

const add = (a: Counts, b: Counts): Counts => {
  const sum = zero();
  for (const c of counters) sum[c] = a[c] + b[c];
  return sum;
};

const fromModelUsage = (u: ModelUsage): Counts => ({
  inputTokens: u.inputTokens,
  // Already includes thinkingTokens (per the SDK), so the two are stored as reported and must
  // never be added together.
  outputTokens: u.outputTokens,
  cacheReadTokens: u.cacheReadInputTokens,
  cacheCreationTokens: u.cacheCreationInputTokens,
  costMicros: Math.round(u.costUSD * 1_000_000),
  // Absent when no turn ran on a CLI that records it, which means none were recorded.
  thinkingTokens: u.thinkingTokens ?? 0,
  webSearchRequests: u.webSearchRequests,
});

// The session's usage rows so far, summed per family, leaving out this result's own rows so a
// retried write computes the same numbers it did the first time. Column names are the constants
// above, never input.
const recordedTotals = async (
  sessionId: string,
  resultUuid: string,
): Promise<Map<ClaudeModel, Counts>> => {
  const sums = counters.map((c) => `COALESCE(SUM("${c}"), 0) AS "${c}"`).join(', ');
  const rows = await sequelize.query<Counts & { model: ClaudeModel }>(
    `SELECT "model", ${sums} FROM "usage"
     WHERE "sessionId" = :sessionId AND "resultUuid" <> :resultUuid
     GROUP BY "model"`,
    { replacements: { sessionId, resultUuid }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map(({ model, ...counts }): [ClaudeModel, Counts] => [model, counts]));
};

// An interrupted turn still yields a result message (error_during_execution, is_error true) whose
// terminal_reason says the abort landed while the model streamed or while tools ran.
export const isCancelledResult = (result: SDKResultMessage): boolean =>
  result.terminal_reason === 'aborted_streaming' || result.terminal_reason === 'aborted_tools';

// The error subtypes are errors whatever is_error says; a success can still carry is_error when
// the turn ended on an API error. A cancelled turn is the user's own stop, never an error.
export const isErrorResult = (result: SDKResultMessage): boolean =>
  !isCancelledResult(result) && (result.is_error || result.subtype !== 'success');

// Told after a session's usage rows have been written, so what a listener reads from the usage
// table is already true. The one listener is the session views' push (sessions/sessions.ts
// watchSessions), which this file cannot import.
type UsageListener = (sessionId: string) => void;

const usageListeners = new Set<UsageListener>();

export const onUsageRecorded = (listener: UsageListener): void => {
  usageListeners.add(listener);
};

const usageRecorded = (sessionId: string): void => {
  for (const listener of usageListeners) {
    try {
      listener(sessionId);
    } catch (error) {
      console.error('A usage listener failed', error);
    }
  }
};

// The tokens one turn spent, all model families together, as its usage rows record them.
export interface TurnTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/*
 * Writes one usage row per model family for a finished turn and returns this turn's cost and the
 * session's running total, both in micros, and the tokens the turn spent.
 *
 * modelUsage is cumulative, not per turn: a resumed session's result carries the totals its
 * transcript saved, earlier turns included. Each row therefore holds the turn's own share, the
 * reported total minus what this session's earlier rows already hold. When any counter reports
 * less than is already recorded, the SDK's running total has restarted (a zeroed crash result, or
 * a transcript that saved no totals), so the reported numbers are this turn's alone.
 *
 * Several model ids can share a family (an alias and its full id, two versions), so they are
 * summed first: the (resultUuid, model) unique key would otherwise keep only one of them.
 * Error results are recorded like any other; they spent tokens too. Once the rows are written the
 * onUsageRecorded listeners are told, so the session's costs reach its owner's clients.
 */
export const recordUsage = async (
  result: SDKResultMessage,
  session: { id: string; accountId: number },
): Promise<{ turnMicros: number; totalMicros: number; turnTokens: TurnTokens }> => {
  const reported = new Map<ClaudeModel, Counts>();
  for (const [modelId, u] of Object.entries(result.modelUsage)) {
    const family = modelFamily(u.canonicalModel ?? modelId);
    reported.set(family, add(reported.get(family) ?? zero(), fromModelUsage(u)));
  }

  const recorded = await recordedTotals(session.id, result.uuid);
  const rows: Array<UsageCreationAttributes> = [];
  let turnMicros = 0;
  const turnTokens: TurnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const [model, now] of reported) {
    const before = recorded.get(model) ?? zero();
    const restarted = counters.some((c) => now[c] < before[c]);
    const turn = zero();
    for (const c of counters) turn[c] = restarted ? now[c] : now[c] - before[c];
    turnMicros += turn.costMicros;
    turnTokens.input += turn.inputTokens;
    turnTokens.output += turn.outputTokens;
    turnTokens.cacheRead += turn.cacheReadTokens;
    turnTokens.cacheWrite += turn.cacheCreationTokens;
    rows.push({
      accountId: session.accountId,
      sessionId: session.id,
      model,
      resultUuid: result.uuid,
      ...turn,
      durationMs: result.duration_ms,
      durationApiMs: result.duration_api_ms,
      ttftMs: result.subtype === 'success' ? (result.ttft_ms ?? null) : null,
      numTurns: result.num_turns,
      terminalReason: result.terminal_reason ?? null,
      isError: isErrorResult(result),
    });
  }
  // A retried write of the same result hits the (resultUuid, model) unique key and is dropped.
  await Usage.bulkCreate(rows, { ignoreDuplicates: true });
  usageRecorded(session.id);

  const [total] = await sequelize.query<{ totalMicros: number }>(
    `SELECT COALESCE(SUM("costMicros"), 0) AS "totalMicros" FROM "usage" WHERE "sessionId" = :sessionId`,
    { replacements: { sessionId: session.id }, type: QueryTypes.SELECT },
  );
  return { turnMicros, totalMicros: total?.totalMicros ?? 0, turnTokens };
};
