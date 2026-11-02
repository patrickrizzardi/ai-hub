import { appendFile, writeFile } from 'node:fs/promises';
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { counters } from './usage';
import type { ClaudeModel, Counts } from './usage';
import { judgeByStates, loadStates } from './usageBaselines';
import type { State, UsageRow, Verdict } from './usageBaselines';
import { callsInTurn, loadCalls, priceCalls } from './usageCalls';
import type { Call } from './usageCalls';
import { atMost, pick, plus, sameCounts, sameTokens, totalsOf, zero } from './usageCounts';
import type { Totals } from './usageCounts';

/*
 * Recomputes the usage rows that the recorder wrote before it counted from the totals its CLI
 * process was handed (usage.ts trackUsage). Those rows hold a process's whole running total where
 * a result's own share belonged, so summing them multiplies the real spend. Run by hand, through
 * scripts/recompute-usage.ts; it is a data fix, not a migration, because it is repeatable, is aimed
 * at one database by whoever runs it, and judges rows against transcripts a fresh database does not
 * have.
 *
 * The primary method is the session's own transcript (usageCalls.ts). Every API call is stored with
 * the usage the API reported, so a result's exact share is the calls of its turn, the `durationMs`
 * before its row was stored, added up and priced. Where that equals the row, the row is right and
 * stays. Where it is smaller, the row holds a running total and becomes the sum. The cost-state
 * method (usageBaselines.ts) is the cross-check: a change both methods give the same share is made
 * ("transcript and cost-state"); one only the transcript can give, because the cost-states are
 * ambiguous about the row, is made too and counted apart ("transcript only"); one the two give
 * differently is left alone and listed.
 *
 * A row is left alone and listed when it cannot be judged: a model or cache write without a
 * verified price, a turn with no call in its window, a window that holds more than the row, a cost
 * that is not the price of its tokens, or a disagreement between the methods. A family with no
 * calls in the session's transcript (the relevance picker's haiku runs) is judged by the
 * cost-states alone. Calls in no row's window are spend that was never recorded (a turn the CLI
 * ran after the result the hub stopped at); they are counted in the report and not turned into rows.
 *
 * A dry run (the default) reads inside a read-only transaction and writes nothing. With apply, the
 * rows to change are written to a backup file first, then each session is updated in one
 * transaction, each row only if it still holds the counters this run read. Running the tool twice
 * changes nothing: a recomputed row equals its window.
 */

export type { Totals } from './usageCounts';

export type Basis = 'transcript and cost-state' | 'transcript only' | 'cost-state only';

export interface RowChange {
  id: number;
  model: ClaudeModel;
  old: Counts;
  new: Counts;
  basis: Basis;
}

export interface RowSkip {
  id: number;
  model: ClaudeModel;
  reason: string;
  costMicros: number;
}

export interface SessionReport {
  sessionId: string;
  old: Totals;
  new: Totals;
  changed: Array<RowChange>;
  skipped: Array<RowSkip>;
  // calls in no row's window: spend no row holds; costMicros is null when a call cannot be priced
  unrecorded: { calls: number; costMicros: number | null };
}

export interface Report {
  applied: boolean;
  backupPath: string | null;
  sessions: Array<SessionReport>;
}

export interface RecomputeOptions {
  apply?: boolean;
  // required with apply: the file the old rows are written to, one JSON object per line
  backupPath?: string;
  // limits the run to these sessions
  sessionIds?: Array<string>;
}

type Decision = { keep: true } | { keep: false; share: Counts; basis: Basis } | { skip: string };

interface Context {
  calls: Array<Call>;
  states: Array<State>;
  previousAt: number | null;
  before: Counts;
}

// The transcript's verdict on a row; null when the transcript holds no call of the row's family.
const judgeByCalls = (row: UsageRow, calls: Array<Call>): Verdict | null => {
  if (!calls.some((c) => c.family === row.model)) return null;
  const window = callsInTurn(calls, row.model, row.createdAt.getTime(), row.durationMs);
  const priced = priceCalls(window);
  if ('unpriced' in priced) return { skip: priced.unpriced };
  const stored = pick(row);
  if (sameCounts(priced.counts, stored)) return { keep: true };
  if (window.length === 0) return { skip: 'no transcript call in its turn' };
  if (sameTokens(priced.counts, stored)) return { skip: 'its cost is not the price of its tokens' };
  if (!atMost(priced.counts, stored)) return { skip: 'its turn holds more than the row' };
  return { keep: false, share: priced.counts };
};

const decide = (row: UsageRow, context: Context): Decision => {
  const { calls, states, previousAt, before } = context;
  const byStates = judgeByStates(row, before, { states, previousAt });
  const byCalls = judgeByCalls(row, calls);
  if (byCalls === null) {
    if ('skip' in byStates) return byStates;
    return byStates.keep ? { keep: true } : { ...byStates, basis: 'cost-state only' };
  }
  if ('skip' in byCalls || byCalls.keep) return byCalls;
  if ('skip' in byStates) return { ...byCalls, basis: 'transcript only' };
  if (!byStates.keep && sameCounts(byStates.share, byCalls.share)) {
    return { ...byCalls, basis: 'transcript and cost-state' };
  }
  return { skip: 'the transcript and the cost-states disagree' };
};

// The calls that no row of the session counts: not in the window of any row of their family.
const unrecordedCalls = (
  calls: Array<Call>,
  rows: Array<UsageRow>,
): SessionReport['unrecorded'] => {
  const orphans = calls.filter(
    (c) =>
      !rows.some(
        (r) =>
          r.model === c.family &&
          callsInTurn([c], r.model, r.createdAt.getTime(), r.durationMs).length > 0,
      ),
  );
  const priced = priceCalls(orphans);
  return {
    calls: orphans.length,
    costMicros: 'unpriced' in priced ? null : priced.counts.costMicros,
  };
};

const judgeSession = (
  sessionId: string,
  rows: Array<UsageRow>,
  evidence: { calls: Array<Call>; states: Array<State> },
): SessionReport => {
  const sums = new Map<ClaudeModel, Counts>();
  const changed: Array<RowChange> = [];
  const skipped: Array<RowSkip> = [];
  const next: Array<Counts> = [];
  // the result before this row's own: a result stores a row per model, all at one time
  const seen: { uuid: string | null; at: number; previousAt: number | null } = {
    uuid: null,
    at: 0,
    previousAt: null,
  };
  for (const row of rows) {
    if (seen.uuid !== row.resultUuid) {
      seen.previousAt = seen.uuid === null ? null : seen.at;
      seen.uuid = row.resultUuid;
      seen.at = row.createdAt.getTime();
    }
    const before = sums.get(row.model) ?? zero();
    sums.set(row.model, plus(before, pick(row)));
    const decision = decide(row, { ...evidence, previousAt: seen.previousAt, before });
    if ('skip' in decision) {
      skipped.push({
        id: row.id,
        model: row.model,
        reason: decision.skip,
        costMicros: row.costMicros,
      });
      next.push(pick(row));
    } else if (decision.keep) {
      next.push(pick(row));
    } else {
      const { share, basis } = decision;
      changed.push({ id: row.id, model: row.model, old: pick(row), new: share, basis });
      next.push(share);
    }
  }
  return {
    sessionId,
    old: totalsOf(rows),
    new: totalsOf(next),
    changed,
    skipped,
    unrecorded: unrecordedCalls(evidence.calls, rows),
  };
};

const NUMBERS = counters.map((c) => `"${c}"`).join(', ');

const loadRows = async (
  sessionIds: Array<string> | undefined,
  transaction: Transaction,
): Promise<Map<string, Array<UsageRow>>> => {
  const rows = await sequelize.query<UsageRow>(
    `SELECT "id", "sessionId", "model", "resultUuid", "createdAt", "durationMs", ${NUMBERS} FROM "usage"
     ${sessionIds === undefined ? '' : 'WHERE "sessionId" IN (:sessionIds)'}
     ORDER BY "sessionId", "id"`,
    { replacements: { sessionIds: sessionIds ?? [] }, type: QueryTypes.SELECT, transaction },
  );
  const bySession = new Map<string, Array<UsageRow>>();
  for (const row of rows) {
    bySession.set(row.sessionId, [...(bySession.get(row.sessionId) ?? []), row]);
  }
  return bySession;
};

const writeBackup = async (path: string, sessions: Array<SessionReport>): Promise<void> => {
  await writeFile(path, '', { flag: 'wx', mode: 0o600 });
  for (const { sessionId, changed } of sessions) {
    for (const change of changed) {
      await appendFile(path, `${JSON.stringify({ sessionId, id: change.id, ...change.old })}\n`);
    }
  }
};

const applySession = async ({ sessionId, changed }: SessionReport): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    for (const change of changed) {
      const set = counters.map((c) => `"${c}" = :new_${c}`).join(', ');
      const same = counters.map((c) => `"${c}" = :old_${c}`).join(' AND ');
      const replacements: Record<string, number | string> = { id: change.id, sessionId };
      for (const c of counters) {
        replacements[`new_${c}`] = change.new[c];
        replacements[`old_${c}`] = change.old[c];
      }
      const [, count] = await sequelize.query(
        `UPDATE "usage" SET ${set} WHERE "id" = :id AND "sessionId" = :sessionId AND ${same}`,
        { replacements, transaction, type: QueryTypes.UPDATE },
      );
      if (count !== 1) {
        throw new Error(
          `Usage row ${change.id} changed since it was read; nothing of ${sessionId} was written`,
        );
      }
    }
  });
};

export const recomputeUsage = async (options: RecomputeOptions = {}): Promise<Report> => {
  const { apply = false, backupPath, sessionIds } = options;
  if (apply && backupPath === undefined) throw new Error('--apply needs --backup <file>');
  const sessions = await sequelize.transaction(async (transaction) => {
    await sequelize.query('SET TRANSACTION READ ONLY', { transaction });
    const bySession = await loadRows(sessionIds, transaction);
    const reports: Array<SessionReport> = [];
    for (const [sessionId, rows] of bySession) {
      const evidence = {
        calls: await loadCalls(sessionId, transaction),
        states: await loadStates(sessionId, transaction),
      };
      reports.push(judgeSession(sessionId, rows, evidence));
    }
    return reports;
  });
  if (apply && backupPath !== undefined) {
    await writeBackup(backupPath, sessions);
    for (const session of sessions) {
      if (session.changed.length > 0) await applySession(session);
    }
  }
  return { applied: apply, backupPath: apply ? (backupPath ?? null) : null, sessions };
};

const usd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

const line = (t: Totals): string =>
  `${usd(t.costMicros)}  in ${t.inputTokens}  out ${t.outputTokens}  cacheRead ${t.cacheReadTokens}  cacheWrite ${t.cacheCreationTokens}`;

const count = <T>(items: Array<T>, key: (item: T) => string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
};

export const renderReport = (report: Report): string => {
  const out: Array<string> = [report.applied ? 'APPLIED' : 'DRY RUN (nothing written)', ''];
  for (const s of report.sessions) {
    if (s.changed.length === 0 && s.skipped.length === 0) continue;
    out.push(`session ${s.sessionId}`);
    out.push(`  old  ${line(s.old)}`, `  new  ${line(s.new)}`);
    out.push(`  rows changed ${s.changed.length}`);
    const reasons = new Map<string, Array<number>>();
    for (const k of s.skipped) reasons.set(k.reason, [...(reasons.get(k.reason) ?? []), k.id]);
    for (const [reason, ids] of reasons) {
      out.push(`  rows left alone ${ids.length}: ${reason} (row ids ${ids.join(', ')})`);
    }
  }
  const all = report.sessions;
  const affected = all.filter((s) => s.changed.length > 0);
  const changed = all.flatMap((s) => s.changed);
  const skipped = all.flatMap((s) => s.skipped);
  out.push('', 'summary');
  out.push(`  sessions with usage ${all.length}, with rows changed ${affected.length}`);
  out.push(`  rows changed ${changed.length}`);
  for (const [basis, n] of count(changed, (c) => c.basis)) out.push(`    ${n} by ${basis}`);
  const heldMicros = skipped.reduce((n, k) => n + k.costMicros, 0);
  out.push(`  rows left alone and listed ${skipped.length}, holding ${usd(heldMicros)}`);
  for (const [reason, n] of count(skipped, (k) => k.reason)) out.push(`    ${n}: ${reason}`);
  out.push(`  table old  ${line(totalsOf(all.map((s) => s.old)))}`);
  out.push(`  table new  ${line(totalsOf(all.map((s) => s.new)))}`);
  const orphanCalls = all.reduce((n, s) => n + s.unrecorded.calls, 0);
  const orphanMicros = all.reduce((n, s) => n + (s.unrecorded.costMicros ?? 0), 0);
  const unpriced = all.filter((s) => s.unrecorded.costMicros === null).length;
  out.push(
    `  calls in no row's window (spend no row holds) ${orphanCalls}, ${usd(orphanMicros)}${unpriced > 0 ? ` (${unpriced} sessions hold calls with no verified price)` : ''}`,
  );
  if (report.backupPath !== null) out.push(`  backup ${report.backupPath}`);
  return out.join('\n');
};
