import type {
  HistoryQuery,
  JobCounts,
  JobStatsRow,
  ScheduledOutcome,
  ScheduledRunView,
} from '@shared/validation/Scheduler';

/*
 * History's figures and filters (docs/mockups frame 10, card #451): the range's `since`, the chips
 * and what each asks the hub, how many runs a chip holds, and the largest context as a share. Pure
 * functions: the clock is passed in.
 */

export const ranges = ['7', '30', 'all'] as const;
export type HistoryRange = (typeof ranges)[number];

export const rangeLabels: Readonly<Record<HistoryRange, string>> = {
  '7': 'Last 7 days',
  '30': 'Last 30 days',
  all: 'All time',
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The instant a range starts at, to the hour so the same range reads the same cached answer all
 * hour; undefined for all time.
 */
export const sinceOf = (range: HistoryRange, now: Date): string | undefined => {
  if (range === 'all') {
    return undefined;
  }
  const hours = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  return new Date(hours - Number(range) * DAY_MS).toISOString();
};

export const runViews = [
  'all',
  'ran',
  'skipped',
  'missed',
  'nothingFound',
  'reportedFindings',
  'madeChanges',
] as const;
export type RunView = (typeof runViews)[number];

export const runViewLabels: Readonly<Record<RunView, string>> = {
  all: 'All',
  ran: 'Ran',
  skipped: 'Skipped',
  missed: 'Missed',
  nothingFound: 'Nothing found',
  reportedFindings: 'Reported findings',
  madeChanges: 'Made changes',
};

/** What a chip asks the hub for. */
export const queryOfView = (view: RunView): Pick<HistoryQuery, 'status' | 'outcome'> => {
  switch (view) {
    case 'all':
      return {};
    case 'ran':
    case 'skipped':
    case 'missed':
      return { status: view };
    case 'nothingFound':
    case 'reportedFindings':
    case 'madeChanges':
      return { outcome: view };
    default: {
      const unknown: never = view;
      throw new Error(`Unknown view ${String(unknown)}`);
    }
  }
};

const sumOf = (counts: ReadonlyArray<JobCounts>, pick: (one: JobCounts) => number): number =>
  counts.reduce((total, one) => total + pick(one), 0);

/**
 * How many runs a chip holds in the range, for one job or all: read off the per-job counts, which
 * the By job table shows too, so a chip and the table never disagree.
 */
export const viewCount = (
  view: RunView,
  rows: ReadonlyArray<JobStatsRow>,
  jobId: number | null,
): number => {
  const counts = rows
    .filter((row) => jobId === null || row.jobId === jobId)
    .map((row) => row.counts);
  switch (view) {
    case 'all':
      return sumOf(counts, (one) => one.runs);
    case 'ran':
      return sumOf(counts, (one) => one.runs - one.skipped - one.missed);
    case 'skipped':
    case 'missed':
    case 'nothingFound':
    case 'reportedFindings':
    case 'madeChanges':
      return sumOf(counts, (one) => one[view]);
    default: {
      const unknown: never = view;
      throw new Error(`Unknown view ${String(unknown)}`);
    }
  }
};

/** The share of its window the largest context reached, in whole percent; null when either figure is missing. */
export const contextShare = (
  run: Pick<ScheduledRunView, 'peakContextTokens' | 'peakContextWindow'>,
): number | null =>
  run.peakContextTokens === null || run.peakContextWindow === null || run.peakContextWindow <= 0
    ? null
    : Math.round((run.peakContextTokens / run.peakContextWindow) * 100);

/** The share from which a context reads amber, as the session meters do. */
export const CONTEXT_WARN_SHARE = 80;

/** The three outcome counts as shares of their sum, for the split bar; all zero when none. */
export const splitOf = (
  counts: Pick<JobCounts, 'nothingFound' | 'reportedFindings' | 'madeChanges'>,
): {
  readonly nothingFound: number;
  readonly reportedFindings: number;
  readonly madeChanges: number;
} => {
  const total = counts.nothingFound + counts.reportedFindings + counts.madeChanges;
  if (total === 0) {
    return { nothingFound: 0, reportedFindings: 0, madeChanges: 0 };
  }
  return {
    nothingFound: (counts.nothingFound / total) * 100,
    reportedFindings: (counts.reportedFindings / total) * 100,
    madeChanges: (counts.madeChanges / total) * 100,
  };
};

const phaseWords: Readonly<Record<NonNullable<ScheduledRunView['phase']>, string>> = {
  waiting: 'Waiting',
  running: 'Running',
  settled: 'Ran',
};

/** Words for a run's status next to its mark: "Ran", "Skipped", "Missed". */
export const statusWord = (run: Pick<ScheduledRunView, 'status' | 'phase'>): string => {
  if (run.status === 'ran') {
    return run.phase === null ? 'Ran' : phaseWords[run.phase];
  }
  return run.status === 'skipped' ? 'Skipped' : 'Missed';
};

/** Why a skipped or missed run did not run: the hub's reason when it gave one (Pause all was on). */
export const statusReason = (
  run: Pick<ScheduledRunView, 'status' | 'skipReason'>,
): string | null => {
  if (run.status === 'skipped') {
    return run.skipReason ?? 'last run still going';
  }
  return run.status === 'missed' ? 'the hub was down' : null;
};

export const outcomeLabels: Readonly<Record<ScheduledOutcome, string>> = {
  nothingFound: 'Nothing found',
  reportedFindings: 'Reported findings',
  madeChanges: 'Made changes',
  unreported: 'No outcome reported',
  failed: 'Failed',
};
