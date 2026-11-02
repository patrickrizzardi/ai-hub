import { appendFile, writeFile } from 'node:fs/promises';
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { baselineFrom, counters } from './usage';
import type { ClaudeModel, Counts } from './usage';

/*
 * Recomputes the usage rows that the recorder wrote before it counted from the totals its CLI
 * process was handed (usage.ts trackUsage). Those rows hold a process's whole running total where
 * a result's own share belonged, so summing them multiplies the real spend. Run by hand, through
 * scripts/recompute-usage.ts; it is a data fix, not a migration, because it is repeatable, is aimed
 * at one database by whoever runs it, and judges rows against transcripts a fresh database does not
 * have.
 *
 * How a row is judged, per session and model family, in the order the rows were written:
 *  - The old recorder stored a result's cumulative total minus the sum of the rows before it, or,
 *    when any counter read lower than that sum, the cumulative total whole. Replaying the sum
 *    (`before`) gives the total each row would have reported if it was a share (`asShare`).
 *  - The CLI writes a cost-state entry to the main transcript after every process, with the same
 *    per-model totals a result carries. A share's total is real when some cost-state written
 *    before the row is at or below it and some written after is at or above it. Then the row is
 *    already a share and stays as it is. The recorder wrote those before the fix too, and they
 *    include a little spend the new tracker would leave out, so they are not recomputed.
 *  - Otherwise the row is a whole running total, unless it is below the state its process loaded
 *    (a running total holds that state), which makes it a share too. Its share is the total minus
 *    the baseline the process was handed: the latest cost-state written before its turn began,
 *    which is the one the tracker takes. The turn began `durationMs` before the row was stored.
 *  - A row that cannot be judged (no cost-state, none at or above its total, a state written in the
 *    instant before the turn began, which the process may or may not have loaded) is left as it is
 *    and listed with the reason. Running the tool twice changes nothing: a recomputed row is a
 *    share, and a share is left alone.
 *
 * A dry run (the default) reads inside a read-only transaction and writes nothing. With apply, the
 * rows to change are written to a backup file first, then each session is updated in one
 * transaction, each row only if it still holds the counters this run read.
 */

export type Totals = Pick<
  Counts,
  'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreationTokens' | 'costMicros'
>;

interface UsageRow extends Counts {
  id: number;
  sessionId: string;
  model: ClaudeModel;
  resultUuid: string;
  createdAt: Date;
  durationMs: number;
}

interface State {
  createdAt: Date;
  totals: Map<ClaudeModel, Counts>;
}

export interface RowChange {
  id: number;
  model: ClaudeModel;
  old: Counts;
  new: Counts;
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

const zero = (): Counts => Object.fromEntries(counters.map((c) => [c, 0])) as Counts;

const plus = (a: Counts, b: Counts): Counts => {
  const sum = zero();
  for (const c of counters) sum[c] = a[c] + b[c];
  return sum;
};

const minus = (a: Counts, b: Counts): Counts => {
  const diff = zero();
  for (const c of counters) diff[c] = a[c] - b[c];
  return diff;
};

const atMost = (a: Counts, b: Counts): boolean => counters.every((c) => a[c] <= b[c]);

const pick = (row: Counts): Counts =>
  Object.fromEntries(counters.map((c) => [c, row[c]])) as Counts;

const totalsOf = (rows: Iterable<Totals>): Totals => {
  const sum = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costMicros: 0,
  };
  for (const row of rows) {
    for (const c of Object.keys(sum) as Array<keyof Totals>) sum[c] += row[c];
  }
  return sum;
};

// A process writes its own cost-state a moment after its result, and the row is stored at the same
// time, so the two can be written in either order: a state up to this long before a row counts as
// written after it.
const SAME_TIME_MS = 5_000;

// The hub starts a session's next turn when the previous result is stored, so a process that
// follows a result by less than this loaded its transcript within LOAD_AFTER_MS of that result; one
// that started later loaded it within this long before its turn.
const LEAD_MS = 3_000;
const LOAD_AFTER_MS = 500;

// The states after a row that are looked at: its process's own, and the next few.
const STATES_AFTER = 4;

const stateOf = (state: State, model: ClaudeModel): Counts => state.totals.get(model) ?? zero();

type Verdict = { keep: true } | { keep: false; share: Counts } | { skip: string };

const judge = (
  row: UsageRow,
  before: Counts,
  context: { states: Array<State>; previousAt: number | null },
): Verdict => {
  const { states, previousAt } = context;
  if (states.length === 0) return { skip: 'the session has no cost-state entry' };
  const written = row.createdAt.getTime();
  const earlier = states.filter((s) => s.createdAt.getTime() <= written);
  const later = states
    .filter((s) => s.createdAt.getTime() > written - SAME_TIME_MS)
    .slice(0, STATES_AFTER + 1);
  const reaches = (total: Counts): boolean =>
    later.some((s) => atMost(total, stateOf(s, row.model)));

  const asShare = plus(before, pick(row));
  // a session's first process counts from zero: nothing was written before it and no row precedes it
  const fresh = earlier.length === 0 && counters.every((c) => before[c] === 0);
  const based = fresh || earlier.some((s) => atMost(stateOf(s, row.model), asShare));
  if (based && reaches(asShare)) return { keep: true };

  // The process loaded the latest state written before it started. Within [loadFrom, loadTo] it is
  // unknown whether a state was loaded, and one that fits under the total could be the baseline.
  const whole = pick(row);
  const turnStart = written - row.durationMs;
  const backToBack = previousAt !== null && turnStart - previousAt <= LEAD_MS;
  const loadFrom = backToBack ? previousAt : turnStart - LEAD_MS;
  const loadTo = backToBack ? previousAt + LOAD_AFTER_MS : turnStart;
  const possible = earlier.filter((s) => {
    const at = s.createdAt.getTime();
    return at > loadFrom && at <= loadTo && atMost(stateOf(s, row.model), whole);
  });
  if (possible.length > 0) return { skip: 'a cost-state landed as its process started' };
  const loaded = earlier.filter((s) => s.createdAt.getTime() <= loadFrom).at(-1);
  if (loaded === undefined) return { keep: true };
  const base = stateOf(loaded, row.model);
  // a running total holds the state its process loaded, so one below it is a share
  if (!atMost(base, whole)) return { keep: true };
  if (!reaches(whole)) return { skip: 'no later cost-state is at or above its total' };
  return { keep: false, share: minus(whole, base) };
};

const judgeSession = (
  sessionId: string,
  rows: Array<UsageRow>,
  states: Array<State>,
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
    const { previousAt } = seen;
    const before = sums.get(row.model) ?? zero();
    sums.set(row.model, plus(before, pick(row)));
    const verdict = judge(row, before, { states, previousAt });
    if ('skip' in verdict) {
      skipped.push({
        id: row.id,
        model: row.model,
        reason: verdict.skip,
        costMicros: row.costMicros,
      });
      next.push(pick(row));
    } else if (verdict.keep) {
      next.push(pick(row));
    } else {
      changed.push({ id: row.id, model: row.model, old: pick(row), new: verdict.share });
      next.push(verdict.share);
    }
  }
  return { sessionId, old: totalsOf(rows), new: totalsOf(next), changed, skipped };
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

const loadStates = async (sessionId: string, transaction: Transaction): Promise<Array<State>> => {
  const rows = await sequelize.query<{ createdAt: Date; modelUsage: unknown }>(
    `SELECT "createdAt", "payload"->'modelUsage' AS "modelUsage" FROM "sessionMessages"
     WHERE "sessionId" = :sessionId AND "subpath" = '' AND "type" = 'cost-state'
     ORDER BY "id"`,
    { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
  );
  return rows.map(({ createdAt, modelUsage }) => ({
    createdAt,
    totals: baselineFrom([{ type: 'cost-state', modelUsage }]),
  }));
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
      reports.push(judgeSession(sessionId, rows, await loadStates(sessionId, transaction)));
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
  const skippedRows = all.flatMap((s) => s.skipped);
  out.push('', 'summary');
  out.push(`  sessions with usage ${all.length}, with rows changed ${affected.length}`);
  out.push(`  rows changed ${affected.reduce((n, s) => n + s.changed.length, 0)}`);
  const heldMicros = skippedRows.reduce((n, k) => n + k.costMicros, 0);
  out.push(`  rows left alone and listed ${skippedRows.length}, holding ${usd(heldMicros)}`);
  out.push(`  table old  ${line(totalsOf(all.map((s) => s.old)))}`);
  out.push(`  table new  ${line(totalsOf(all.map((s) => s.new)))}`);
  const skips = new Map<string, number>();
  for (const k of skippedRows) skips.set(k.reason, (skips.get(k.reason) ?? 0) + 1);
  for (const [reason, count] of skips) out.push(`  left alone, ${reason}: ${count}`);
  if (report.backupPath !== null) out.push(`  backup ${report.backupPath}`);
  return out.join('\n');
};
