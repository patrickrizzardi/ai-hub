import { createHash } from 'node:crypto';
import { open, readFile, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { counters } from './usage';
import type { ClaudeModel, Counts } from './usage';
import { judgeByStates, loadStates, stateOf } from './usageBaselines';
import type { State, UsageRow, Verdict } from './usageBaselines';
import { assignCalls, loadCalls, priceCalls } from './usageCalls';
import type { Call } from './usageCalls';
import { atMost, minus, pick, plus, sameCounts, sameTokens, totalsOf, zero } from './usageCounts';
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
 * stays. Where it is smaller, the row holds a running total and becomes the sum, if something
 * independent of the transcript's window says so:
 *  - the cost-states (usageBaselines.ts) give the same share ("transcript and cost-state"); or
 *  - they cannot judge the row, but the baseline the sum implies (the row's total minus the sum)
 *    is exactly a cost-state the session stored before the turn began, in every counter
 *    ("transcript and implied baseline").
 * A change the cost-states contradict, and one nothing corroborates, is left alone and listed.
 *
 * A call credits at most one row. A call in two rows' windows is contested: neither row is
 * changed, and the call is counted. A call in no window is spend no row holds (a turn the CLI ran
 * after the result the hub stopped at, or after the last row) and is listed, not turned into a row.
 *
 * A row is also left alone and listed when it cannot be judged: a model or cache write without a
 * verified price, a turn with no call in its window, a window that holds more than the row, or a
 * cost that is not the price of its tokens. A family with no calls in the session's transcript (the
 * relevance picker's haiku runs) is judged by the cost-states alone. A session whose new rows add
 * up to more than its latest cost-state is flagged: that state is the last writer's running total,
 * and processes that forked from one stale state each continue their own, so it can undercount.
 *
 * A dry run (the default) reads in one repeatable-read, read-only transaction, writes nothing, and
 * prints a digest of the changes it would make. Apply takes that digest (`--plan`), plans again,
 * and refuses when its own plan hashes differently, so what is written is what was read. Before it
 * plans, apply refuses a backup path that is not on a mount from the host: a container's own disk
 * (an overlay), memory (tmpfs) or Docker's storage is gone with the container. It then writes the
 * rows to change to the backup file, syncs the file and its folder, and reads the file back,
 * comparing every row's id and old values with the rows about to change, before the first update.
 * Each session is then updated in one transaction, each row only if it still holds the counters this
 * run read, and each session is reported as it commits, so a run that stops part way can be resumed
 * (a second run skips what is done). Running the tool twice changes nothing: a recomputed row
 * equals its window.
 */

export type { Totals } from './usageCounts';

export type Basis =
  'transcript and cost-state' | 'transcript and implied baseline' | 'cost-state only';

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
  unclaimed: Array<{ messageId: string; at: string; model: ClaudeModel }>;
  // calls in more than one row's window of their family
  contested: number;
  // families whose new rows add up to more than the session's latest cost-state
  aboveCostState: Array<{ model: ClaudeModel; rowsMicros: number; stateMicros: number }>;
}

export interface Report {
  database: string;
  applied: boolean;
  backupPath: string | null;
  sessions: Array<SessionReport>;
}

type Decision = { keep: true } | { keep: false; share: Counts; basis: Basis } | { skip: string };

interface Context {
  calls: Array<Call>;
  window: Array<Call>;
  contested: Set<Call>;
  states: Array<State>;
  previousAt: number | null;
  before: Counts;
}

// The transcript's verdict on a row; null when the transcript holds no call of the row's family.
const judgeByCalls = (row: UsageRow, context: Context): Verdict | null => {
  const { calls, window, contested } = context;
  if (!calls.some((c) => c.family === row.model)) return null;
  if (window.some((c) => contested.has(c))) {
    return { skip: "a call in its turn is also in another row's turn" };
  }
  const priced = priceCalls(window);
  if ('unpriced' in priced) return { skip: priced.unpriced };
  const stored = pick(row);
  if (sameCounts(priced.counts, stored)) return { keep: true };
  if (window.length === 0) return { skip: 'no transcript call in its turn' };
  if (sameTokens(priced.counts, stored)) return { skip: 'its cost is not the price of its tokens' };
  if (!atMost(priced.counts, stored)) return { skip: 'its turn holds more than the row' };
  return { keep: false, share: priced.counts };
};

// Whether the baseline a share implies, the row's total minus the share, is exactly a cost-state
// the session stored before the row's turn began.
const impliesAStoredState = (row: UsageRow, share: Counts, states: Array<State>): boolean => {
  const implied = minus(pick(row), share);
  const turnStart = row.createdAt.getTime() - row.durationMs;
  return states.some(
    (s) => s.createdAt.getTime() <= turnStart && sameCounts(stateOf(s, row.model), implied),
  );
};

const decide = (row: UsageRow, context: Context): Decision => {
  const { states, previousAt, before } = context;
  const byStates = judgeByStates(row, before, { states, previousAt });
  const byCalls = judgeByCalls(row, context);
  if (byCalls === null) {
    if ('skip' in byStates) return byStates;
    return byStates.keep ? { keep: true } : { ...byStates, basis: 'cost-state only' };
  }
  if ('skip' in byCalls || byCalls.keep) return byCalls;
  if ('skip' in byStates) {
    return impliesAStoredState(row, byCalls.share, states)
      ? { ...byCalls, basis: 'transcript and implied baseline' }
      : { skip: 'the transcript alone says so: no stored cost-state is the baseline it implies' };
  }
  if (!byStates.keep && sameCounts(byStates.share, byCalls.share)) {
    return { ...byCalls, basis: 'transcript and cost-state' };
  }
  return { skip: 'the transcript and the cost-states disagree' };
};

// The families whose new rows add up to more than the session's latest cost-state.
const aboveLatestState = (
  rows: Array<UsageRow>,
  next: Array<Counts>,
  states: Array<State>,
): SessionReport['aboveCostState'] => {
  const latest = states.at(-1);
  if (latest === undefined) return [];
  const sums = new Map<ClaudeModel, number>();
  rows.forEach((row, i) =>
    sums.set(row.model, (sums.get(row.model) ?? 0) + (next[i]?.costMicros ?? 0)),
  );
  return [...sums]
    .map(([model, rowsMicros]) => ({
      model,
      rowsMicros,
      stateMicros: stateOf(latest, model).costMicros,
    }))
    .filter(
      ({ model, rowsMicros, stateMicros }) => latest.totals.has(model) && rowsMicros > stateMicros,
    );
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
  const { windows, contested, unclaimed } = assignCalls(
    evidence.calls,
    rows.map((r) => ({
      model: r.model,
      storedAt: r.createdAt.getTime(),
      durationMs: r.durationMs,
    })),
  );
  // the result before this row's own: a result stores a row per model, all at one time
  const seen: { uuid: string | null; at: number; previousAt: number | null } = {
    uuid: null,
    at: 0,
    previousAt: null,
  };
  rows.forEach((row, i) => {
    if (seen.uuid !== row.resultUuid) {
      seen.previousAt = seen.uuid === null ? null : seen.at;
      seen.uuid = row.resultUuid;
      seen.at = row.createdAt.getTime();
    }
    const before = sums.get(row.model) ?? zero();
    sums.set(row.model, plus(before, pick(row)));
    const decision = decide(row, {
      ...evidence,
      window: windows[i] ?? [],
      contested,
      previousAt: seen.previousAt,
      before,
    });
    if ('skip' in decision) {
      const { id, model, costMicros } = row;
      skipped.push({ id, model, reason: decision.skip, costMicros });
      next.push(pick(row));
    } else if (decision.keep) {
      next.push(pick(row));
    } else {
      const { share, basis } = decision;
      changed.push({ id: row.id, model: row.model, old: pick(row), new: share, basis });
      next.push(share);
    }
  });
  const priced = priceCalls(unclaimed);
  return {
    sessionId,
    old: totalsOf(rows),
    new: totalsOf(next),
    changed,
    skipped,
    unrecorded: {
      calls: unclaimed.length,
      costMicros: 'unpriced' in priced ? null : priced.counts.costMicros,
    },
    unclaimed: unclaimed.map((c) => ({
      messageId: c.messageId,
      at: new Date(c.end).toISOString(),
      model: c.family,
    })),
    contested: contested.size,
    aboveCostState: aboveLatestState(rows, next, evidence.states),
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

// Filesystems whose contents go with the process or the container.
const EPHEMERAL = new Set([
  'overlay',
  'aufs',
  'tmpfs',
  'ramfs',
  'proc',
  'sysfs',
  'devtmpfs',
  'devpts',
  'mqueue',
  'cgroup',
  'cgroup2',
]);

// What is wrong with keeping a backup in `directory`, from the text of /proc/self/mountinfo; null
// when it is on a mount from the host. The mount holding the folder is the one with the longest
// mount point above it. A folder on the container's overlay, on memory, or on Docker's own
// storage (a volume `docker run --rm` removes) is refused; a bind mount shows the host's
// filesystem and the host path it was cut from.
export const backupLocationProblem = (mountInfo: string, directory: string): string | null => {
  let best: { mountPoint: string; type: string; root: string } | null = null;
  for (const line of mountInfo.split('\n')) {
    const [before, after] = line.split(' - ');
    const [, , , root, rawMountPoint] = before?.split(' ') ?? [];
    const [type] = after?.split(' ') ?? [];
    const mountPoint = rawMountPoint?.replaceAll('\\040', ' ');
    if (mountPoint === undefined || type === undefined || root === undefined) continue;
    const holds =
      directory === mountPoint || directory.startsWith(mountPoint === '/' ? '/' : `${mountPoint}/`);
    if (holds && (best === null || mountPoint.length >= best.mountPoint.length)) {
      best = { mountPoint, type, root };
    }
  }
  if (best === null) return `no mount holds ${directory}`;
  if (EPHEMERAL.has(best.type)) {
    return `${directory} is on ${best.type}, which goes with the container`;
  }
  if (/^\/var\/lib\/(docker|containerd)\b/.test(best.root)) {
    return `${directory} is on Docker's own storage, which goes with the container`;
  }
  return null;
};

// Refuses a backup path that would not outlive the process (see backupLocationProblem).
export const checkBackupLocation = async (path: string): Promise<void> => {
  const directory = await realpath(dirname(resolve(path)));
  const mountInfo = await readFile('/proc/self/mountinfo', 'utf8').catch(() => null);
  if (mountInfo === null) {
    throw new Error('Cannot tell whether the backup folder is on a mount from the host');
  }
  const problem = backupLocationProblem(mountInfo, directory);
  if (problem !== null) {
    throw new Error(
      `Refusing --apply: ${problem}. Put the backup on a bind-mounted folder such as backups/.`,
    );
  }
};

// What the backup holds for the changes: one JSON object per line, in plan order.
const backupLines = (sessions: Array<SessionReport>): Array<string> =>
  sessions.flatMap(({ sessionId, changed }) =>
    changed.map((change) => JSON.stringify({ sessionId, id: change.id, ...change.old })),
  );

// Writes the rows about to change to a file that is not overwritten, syncs the file and its
// folder, then reads it back and compares every row with the one about to change. An apply that
// cannot read back exactly what it will overwrite writes nothing.
const writeBackup = async (path: string, sessions: Array<SessionReport>): Promise<void> => {
  const lines = backupLines(sessions);
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(lines.map((l) => `${l}\n`).join(''));
    await file.sync();
  } finally {
    await file.close();
  }
  const folder = await open(dirname(resolve(path)), 'r');
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
  const back = (await readFile(path, 'utf8')).split('\n').filter((l) => l !== '');
  const same =
    back.length === lines.length &&
    back.every((l, i) => JSON.stringify(JSON.parse(l)) === lines[i]);
  if (!same) {
    throw new Error(
      `The backup ${path} does not hold the rows about to change; nothing was written`,
    );
  }
};

// A hash over every change a plan would make: session, row id, old and new counters, in sorted
// order. The dry run prints it and apply must be given it, so apply writes what a person read.
export const planDigest = (plan: Report): string => {
  const entries = plan.sessions.flatMap(({ sessionId, changed }) =>
    changed.map(
      (c) =>
        `${sessionId}|${c.id}|${counters.map((k) => c.old[k]).join(',')}|${counters.map((k) => c.new[k]).join(',')}`,
    ),
  );
  return createHash('sha256').update(entries.sort().join('\n')).digest('hex');
};

// Updates a session's rows in one transaction, each only if it still holds the counters that were
// read; any other row, and the whole session, stays as it was.
export const applySession = async ({ sessionId, changed }: SessionReport): Promise<void> => {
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

// Judges every row, reading in one repeatable-read, read-only transaction so all of it is one
// moment of the database. Writes nothing.
export const planRecompute = async (sessionIds?: Array<string>): Promise<Report> => {
  const sessions = await sequelize.transaction(async (transaction) => {
    await sequelize.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY', {
      transaction,
    });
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
  const { host } = sequelize.config;
  return {
    database: `${sequelize.getDatabaseName()} on ${host ?? 'localhost'}`,
    applied: false,
    backupPath: null,
    sessions,
  };
};

// Writes a plan: the backup first, then one transaction per session, each reported as it commits.
export const applyPlan = async (
  plan: Report,
  backupPath: string,
  onSessionApplied?: (session: SessionReport) => void,
): Promise<Report> => {
  await writeBackup(backupPath, plan.sessions);
  for (const session of plan.sessions) {
    if (session.changed.length === 0) continue;
    await applySession(session);
    onSessionApplied?.(session);
  }
  return { ...plan, applied: true, backupPath };
};

export interface ApplyOptions {
  backupPath?: string;
  // the digest the dry run printed
  digest?: string;
  sessionIds?: Array<string>;
  // told of each session as its transaction commits
  onSessionApplied?: (session: SessionReport) => void;
}

// The apply run: refuses a backup that would not outlive the process before it plans, and a plan
// that is not the one the digest names before it writes. `check` is the location test.
export const applyRecompute = async (
  options: ApplyOptions,
  check: (path: string) => Promise<void> = checkBackupLocation,
): Promise<Report> => {
  const { backupPath, digest, sessionIds, onSessionApplied } = options;
  if (backupPath === undefined) throw new Error('--apply needs --backup <file>');
  if (digest === undefined) throw new Error('--apply needs --plan <digest> from a dry run');
  await check(backupPath);
  const plan = await planRecompute(sessionIds);
  const own = planDigest(plan);
  if (own !== digest) {
    throw new Error(
      `The plan now hashes to ${own}, not ${digest}; read the dry run again. Nothing was written.`,
    );
  }
  return applyPlan(plan, backupPath, onSessionApplied);
};

const usd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

const line = (t: Totals): string =>
  `${usd(t.costMicros)}  in ${t.inputTokens}  out ${t.outputTokens}  cacheRead ${t.cacheReadTokens}  cacheWrite ${t.cacheCreationTokens}`;

const count = <T>(items: Array<T>, key: (item: T) => string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return counts;
};

const renderSession = (s: SessionReport): Array<string> => {
  const out = [`session ${s.sessionId}`, `  old  ${line(s.old)}`, `  new  ${line(s.new)}`];
  out.push(`  rows changed ${s.changed.length}`);
  const reasons = new Map<string, Array<number>>();
  for (const k of s.skipped) reasons.set(k.reason, [...(reasons.get(k.reason) ?? []), k.id]);
  for (const [reason, ids] of reasons) {
    out.push(`  rows left alone ${ids.length}: ${reason} (row ids ${ids.join(', ')})`);
  }
  if (s.contested > 0) out.push(`  calls in more than one row's turn ${s.contested}`);
  if (s.unrecorded.calls > 0) {
    const ids = s.unclaimed.map((c) => c.messageId).join(', ');
    out.push(`  calls no row gets ${s.unrecorded.calls}: ${ids}`);
  }
  for (const f of s.aboveCostState) {
    out.push(
      `  ${f.model} rows ${usd(f.rowsMicros)} are above the latest cost-state ${usd(f.stateMicros)}`,
    );
  }
  return out;
};

export const renderReport = (report: Report): string => {
  const out: Array<string> = [
    report.applied ? 'APPLIED' : 'DRY RUN (nothing written)',
    `database ${report.database}`,
    '',
  ];
  for (const s of report.sessions) {
    const quiet = s.changed.length === 0 && s.skipped.length === 0 && s.contested === 0;
    if (quiet && s.unrecorded.calls === 0) continue;
    out.push(...renderSession(s));
  }
  const all = report.sessions;
  const changed = all.flatMap((s) => s.changed);
  const skipped = all.flatMap((s) => s.skipped);
  out.push('', 'summary');
  const affected = all.filter((s) => s.changed.length > 0).length;
  out.push(`  sessions with usage ${all.length}, with rows changed ${affected}`);
  out.push(`  rows changed ${changed.length}`);
  out.push(`  plan digest ${planDigest(report)}`);
  for (const [basis, n] of count(changed, (c) => c.basis)) out.push(`    ${n} by ${basis}`);
  const heldMicros = skipped.reduce((n, k) => n + k.costMicros, 0);
  out.push(`  rows left alone and listed ${skipped.length}, holding ${usd(heldMicros)}`);
  for (const [reason, n] of count(skipped, (k) => k.reason)) out.push(`    ${n}: ${reason}`);
  out.push(`  calls in more than one row's turn ${all.reduce((n, s) => n + s.contested, 0)}`);
  out.push(`  table old  ${line(totalsOf(all.map((s) => s.old)))}`);
  out.push(`  table new  ${line(totalsOf(all.map((s) => s.new)))}`);
  const orphanCalls = all.reduce((n, s) => n + s.unrecorded.calls, 0);
  const orphanMicros = all.reduce((n, s) => n + (s.unrecorded.costMicros ?? 0), 0);
  const unpriced = all.filter((s) => s.unrecorded.costMicros === null).length;
  out.push(
    `  calls no row gets ${orphanCalls}, ${usd(orphanMicros)}${unpriced > 0 ? ` (${unpriced} sessions hold calls with no verified price)` : ''}`,
  );
  const above = all.filter((s) => s.aboveCostState.length > 0);
  out.push(`  sessions whose new rows are above their latest cost-state ${above.length}`);
  for (const s of above) out.push(`    ${s.sessionId}`);
  if (report.backupPath !== null) out.push(`  backup ${report.backupPath}`);
  if (!report.applied && changed.length > 0) {
    out.push('  to apply what is printed above: --apply --backup <file> --plan <the digest above>');
  }
  return out.join('\n');
};
