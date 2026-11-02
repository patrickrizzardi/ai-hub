import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import { baselineFrom, counters } from './usage';
import type { ClaudeModel, Counts } from './usage';
import { atMost, minus, pick, plus, zero } from './usageCounts';

/*
 * Judges a usage row from the cost-state entries the CLI writes to the main transcript after every
 * process, with the same per-model totals a result carries. It is the recompute tool's second
 * opinion (usageRecompute.ts): the transcript's own calls price a row exactly, and this says whether
 * the row was a share or a process's whole running total, from the totals alone.
 *
 *  - The old recorder stored a result's cumulative total minus the sum of the rows before it, or,
 *    when any counter read lower than that sum, the cumulative total whole. Replaying the sum
 *    (`before`) gives the total each row would have reported if it was a share (`asShare`).
 *  - A share's total is real when some cost-state written before the row is at or below it and some
 *    written after is at or above it.
 *  - Otherwise the row is a whole running total, unless it is below the state its process loaded (a
 *    running total holds that state), which makes it a share too. Its share is the total minus the
 *    baseline the process was handed: the latest cost-state written before its turn began, which is
 *    the one the tracker takes. The turn began `durationMs` before the row was stored.
 *  - A state written in the instant before the turn began may or may not have been loaded, so the
 *    row is not judged.
 */

export interface UsageRow extends Counts {
  id: number;
  sessionId: string;
  model: ClaudeModel;
  resultUuid: string;
  createdAt: Date;
  durationMs: number;
}

export interface State {
  createdAt: Date;
  totals: Map<ClaudeModel, Counts>;
}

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

export const stateOf = (state: State, model: ClaudeModel): Counts =>
  state.totals.get(model) ?? zero();

export type Verdict = { keep: true } | { keep: false; share: Counts } | { skip: string };

export const judgeByStates = (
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

export const loadStates = async (
  sessionId: string,
  transaction: Transaction,
): Promise<Array<State>> => {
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
