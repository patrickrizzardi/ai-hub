import { QueryTypes } from 'sequelize';
import type {
  ModelUsage,
  SDKResultMessage,
  SessionStore,
  SessionStoreEntry,
} from '@anthropic-ai/claude-agent-sdk';
import { sequelize } from '../../database/models';
import Usage from '../../database/models/Usage';
import { claudeModel } from '../../../shared/validation/Claude';
import type { UsageCreationAttributes } from '../../../shared/validation/Usage';
import { isRecord } from '../../../shared/utils/isRecord';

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

export const counters = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheCreationTokens',
  'costMicros',
  'thinkingTokens',
  'webSearchRequests',
] as const;

export type Counts = Record<(typeof counters)[number], number>;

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

// What a CLI process had already counted when it started, per family: the totals of the last
// cost-state entry in the transcript it was handed. Empty for a new session, and for a transcript
// that saved no totals.
export type Baseline = Map<ClaudeModel, Counts>;

const num = (value: unknown): number => (typeof value === 'number' ? value : 0);

// Model usages summed per family. Several model ids can share a family (an alias and its full id).
// An id naming no family throws, or is left out when lenient.
const totalsByFamily = (usages: Iterable<[string, ModelUsage]>, lenient: boolean): Baseline => {
  const totals: Baseline = new Map();
  for (const [modelId, u] of usages) {
    try {
      const family = modelFamily(u.canonicalModel ?? modelId);
      totals.set(family, add(totals.get(family) ?? zero(), fromModelUsage(u)));
    } catch (error) {
      if (!lenient) throw error;
    }
  }
  return totals;
};

// The totals a transcript's last cost-state entry holds. The CLI writes a cost-state entry after a
// turn, with the same per-model shape a result's modelUsage has, and a resumed process starts
// counting from the last one it finds. A model id naming no family is left out: the result that
// carries the same id is refused by modelFamily, which is where that is reported.
export const baselineFrom = (entries: ReadonlyArray<SessionStoreEntry> | null): Baseline => {
  const usages: Array<[string, ModelUsage]> = [];
  const last = entries?.findLast((entry) => entry.type === 'cost-state');
  if (last === undefined || !isRecord(last['modelUsage'])) return new Map();
  for (const [modelId, raw] of Object.entries(last['modelUsage'])) {
    if (!isRecord(raw)) continue;
    const u: ModelUsage = {
      inputTokens: num(raw['inputTokens']),
      outputTokens: num(raw['outputTokens']),
      cacheReadInputTokens: num(raw['cacheReadInputTokens']),
      cacheCreationInputTokens: num(raw['cacheCreationInputTokens']),
      thinkingTokens: num(raw['thinkingTokens']),
      webSearchRequests: num(raw['webSearchRequests']),
      costUSD: num(raw['costUSD']),
      contextWindow: 0,
      maxOutputTokens: 0,
      ...(typeof raw['canonicalModel'] === 'string'
        ? { canonicalModel: raw['canonicalModel'] }
        : {}),
    };
    usages.push([modelId, u]);
  }
  return totalsByFamily(usages, true);
};

// A result's cumulative modelUsage, summed per family.
const reportedTotals = (result: SDKResultMessage): Baseline =>
  totalsByFamily(Object.entries(result.modelUsage), false);

const hasRestarted = (before: Counts, now: Counts): boolean => {
  const counted = counters.filter((c) => before[c] > 0);
  return counted.length > 0 && counted.every((c) => now[c] < before[c]);
};

const rowShare = (before: Counts, now: Counts): Counts => {
  const restarted = hasRestarted(before, now);
  const share = zero();
  for (const c of counters) share[c] = restarted ? now[c] : Math.max(now[c] - before[c], 0);
  return share;
};

const advanced = (baseline: Baseline, reported: Baseline): Baseline => {
  const next: Baseline = new Map(baseline);
  for (const [model, now] of reported) {
    const before = baseline.get(model);
    if (before === undefined || hasRestarted(before, now)) {
      next.set(model, now);
      continue;
    }
    const highest = zero();
    for (const c of counters) highest[c] = Math.max(before[c], now[c]);
    next.set(model, highest);
  }
  return next;
};

// What recording a result found: its cost, the session's running total, and the tokens it spent.
export interface RecordedUsage {
  turnMicros: number;
  totalMicros: number;
  turnTokens: TurnTokens;
}

export interface UsageTracker {
  // the store to give the CLI process, which notes the transcript it is handed
  store: SessionStore;
  // records one result of the process (recordUsage), then counts the next one from it
  record: (
    result: SDKResultMessage,
    session: { id: string; accountId: number },
  ) => ReturnType<typeof recordUsage>;
}

/*
 * Tracks what one CLI process has counted, so each of its results is recorded as its own share.
 * The first result counts from the totals of the transcript the process was handed (noted when the
 * store loads it), not from the session's latest total: the CLI writes a turn's cost-state a couple
 * of seconds after its result, so a process started right behind another loads the transcript
 * before that entry exists and counts from the one before it. A process can yield several
 * results (a message pushed in its last moments is run as a turn of its own), each cumulative
 * over the process, so every result after the first counts from the one before it, and advances
 * only the families it reports. The baseline is the first load of the main transcript: a later
 * load (the process re-reading its transcript) would hold entries newer than the totals it counts
 * from. Calls to record run one after another in the order made, so two overlapping calls cannot
 * both count from the same baseline.
 */
export const trackUsage = (store: SessionStore): UsageTracker => {
  let baseline: Baseline = new Map();
  let loaded = false;
  let queue: Promise<unknown> = Promise.resolve();
  return {
    store: {
      ...store,
      load: async (key) => {
        const entries = await store.load(key);
        if ((key.subpath ?? '') === '' && !loaded) {
          loaded = true;
          baseline = baselineFrom(entries);
        }
        return entries;
      },
    },
    record: async (result, session) => {
      const recorded = queue.then(async () => {
        const turn = await recordUsage(result, session, baseline);
        baseline = advanced(baseline, reportedTotals(result));
        return turn;
      });
      queue = recorded.catch(() => undefined);
      return recorded;
    },
  };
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

export const noTokens: TurnTokens = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
});

export const addTokens = (a: TurnTokens, b: TurnTokens): TurnTokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

/*
 * Writes one usage row per model family for a finished turn and returns this turn's cost and the
 * session's running total, both in micros, and the tokens the turn spent.
 *
 * modelUsage is cumulative over the CLI process (the SDK: "cumulative across turns", "a resumed
 * session continues from the totals its transcript saved"), not per turn. Each row therefore holds
 * the result's own share: the reported total minus the baseline the process started from (see
 * trackUsage, which also advances it between results), so a result whose process started before the previous turn's totals were saved
 * is neither inflated nor short. When every counter the baseline holds reports less than it, the
 * process's running total has restarted (a zeroed crash result, a /clear), so the reported numbers
 * are this turn's alone. A single counter reading low is no restart: it adds nothing this turn.
 *
 * Several model ids can share a family (an alias and its full id, two versions), so they are
 * summed first: the (resultUuid, model) unique key would otherwise keep only one of them.
 * Error results are recorded like any other; they spent tokens too. Once the rows are written the
 * onUsageRecorded listeners are told, so the session's costs reach its owner's clients.
 */
export const recordUsage = async (
  result: SDKResultMessage,
  session: { id: string; accountId: number },
  baseline: Baseline,
): Promise<RecordedUsage> => {
  const reported = reportedTotals(result);
  const rows: Array<UsageCreationAttributes> = [];
  let turnMicros = 0;
  let turnTokens = noTokens;
  for (const [model, now] of reported) {
    const before = baseline.get(model) ?? zero();
    const turn = rowShare(before, now);
    turnMicros += turn.costMicros;
    turnTokens = addTokens(turnTokens, {
      input: turn.inputTokens,
      output: turn.outputTokens,
      cacheRead: turn.cacheReadTokens,
      cacheWrite: turn.cacheCreationTokens,
    });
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
