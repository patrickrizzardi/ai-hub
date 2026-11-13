import type { StartFailureCause } from '@shared/validation/Services';
import { STARTING_CAP_MS, startFailureCause } from '@shared/validation/Services';

import { plural } from '../../secrets/logic/format';

/*
 * What the Services page says about a slow start: the clock against the hub's limit, why the
 * service is slow (read from its log), the log a start has written so far, and how a start that
 * failed at the limit or exited reads. The hub sends only the last ten lines with each push
 * (docs/services.md), so the page keeps the lines it has seen and adds the new ones (mergeLog).
 */

/** "14 s", "3 min 12 s", "10 min": a span of time to the whole second. */
export const durationWords = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes === 0) {
    return `${rest} s`;
  }
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
};

const capMinutes = Math.round(STARTING_CAP_MS / 60_000);

/**
 * The hub's last report of how long a start has gone on (`elapsedMs`, measured on the hub's clock)
 * and when this browser got it (`reportedAt`, on this browser's clock).
 */
export interface RecoveryReport {
  readonly elapsedMs: number;
  readonly reportedAt: number;
}

/**
 * A recovering start's clock at `now` (this browser's clock): the hub's report counted on by the
 * time since it arrived, never past the limit, and the limit. The two clocks are never compared, so
 * a browser whose clock is set wrong still shows the right time.
 */
export const recoveryClock = (
  report: RecoveryReport,
  now: number,
): { readonly elapsed: string; readonly limit: string } => ({
  elapsed: durationWords(
    Math.min(STARTING_CAP_MS, report.elapsedMs + Math.max(0, now - report.reportedAt)),
  ),
  limit: `of ${durationWords(STARTING_CAP_MS)}`,
});

/** The most lines the page keeps of one start; older ones fall off the top. */
export const MAX_LOG_LINES = 500;

const sameRun = (
  held: ReadonlyArray<string>,
  from: number,
  incoming: ReadonlyArray<string>,
  size: number,
): boolean => {
  for (let index = 0; index < size; index += 1) {
    if (held[from + index] !== incoming[index]) {
      return false;
    }
  }
  return true;
};

/**
 * The lines kept so far with a push's last lines added: where the end of `held` is the start of
 * `incoming`, only what follows it is new; with no overlap at all (more lines came between two
 * pushes than one push carries) every incoming line is. `added` counts the new lines, for the
 * paused log's "N new lines" and the quiet clock.
 */
export const mergeLog = (
  held: ReadonlyArray<string>,
  incoming: ReadonlyArray<string>,
): { readonly lines: ReadonlyArray<string>; readonly added: number } => {
  let overlap = 0;
  for (let size = Math.min(held.length, incoming.length); size > 0; size -= 1) {
    if (sameRun(held, held.length - size, incoming, size)) {
      overlap = size;
      break;
    }
  }
  const added = incoming.slice(overlap);
  if (added.length === 0) {
    return { lines: held, added: 0 };
  }
  return { lines: [...held, ...added].slice(-MAX_LOG_LINES), added: added.length };
};

/** The paused log's foot: how many lines came after the pause ("Paused · 6 new lines since you paused"). */
export const pausedWords = (fresh: number): string =>
  `Paused · ${fresh === 0 ? 'no new lines' : plural(fresh, 'new line')} since you paused`;

/** The following log's foot: how long ago the last new line came. */
export const lastLineWords = (ms: number): string =>
  ms < 1_000 ? 'Last line just now' : `Last line ${durationWords(ms)} ago`;

/** Why a start is slow, as its log shows it: a crash replay, saved data loading, or not known. */
export type RecoveryCause = 'crash' | 'loading' | 'unknown';

// the lines each service writes while it does the slow work, so a page that opens mid-way still
// knows what it is
const signs: Partial<Record<string, { cause: RecoveryCause; pattern: RegExp }>> = {
  postgres: {
    cause: 'crash',
    pattern: /not properly shut down|automatic recovery in progress|redo (?:starts|in progress)/i,
  },
  mysql: { cause: 'crash', pattern: /not shut ?down normally|crash recovery|apply batch/i },
  dragonfly: { cause: 'loading', pattern: /\bloading \S+\.(?:dfs|rdb)\b|load(?:ing)? snapshot/i },
};

export const recoveryCause = (service: string, lines: ReadonlyArray<string>): RecoveryCause => {
  const sign = signs[service];
  return sign !== undefined && lines.some((line) => sign.pattern.test(line))
    ? sign.cause
    : 'unknown';
};

/** The bold line under a Recovering row: what the service is doing, and that it is not stuck. */
export const recoveringLead = (label: string, cause: RecoveryCause): string => {
  const doing: Record<RecoveryCause, string> = {
    crash: `${label} is replaying its log after a crash. This can take several minutes; it is working, not stuck.`,
    loading: `${label} is loading its saved data into memory. This can take several minutes; it is working, not stuck.`,
    unknown: `${label} is taking longer than usual to start. It is still running, so the hub keeps waiting.`,
  };
  return doing[cause];
};

/** Who is waiting for the instance, by project: "A Storefront session is waiting for it." */
const waiting = (project: string | undefined, leases: number): string => {
  if (leases === 0) {
    return '';
  }
  const named = project === undefined ? '' : `${project} `;
  return leases === 1
    ? ` A ${named}session is waiting for it.`
    : ` ${leases} ${named}sessions are waiting for it.`;
};

/** The dim line under it: how long the hub waits, and who waits with it. */
export const recoveringNext = (project: string | undefined, leases: number): string =>
  `The hub waits up to ${capMinutes} minutes for it, then stops it and marks it failed.${waiting(project, leases)}`;

/** The row's line while a normal start runs, before any log arrives. */
export const startingLine = (
  project: string | undefined,
  leases: number,
  since: string,
): string => {
  if (leases === 0) {
    return `Starting · ${since}`;
  }
  const named = project === undefined ? '' : `${project} `;
  const who = leases === 1 ? `A ${named}session is` : `${plural(leases, `${named}session`)} are`;
  return `${who} waiting for it · ${since}`;
};

/** The quiet log's reason, after "No new lines for …". */
export const quietReason = (label: string, cause: RecoveryCause): string => {
  const why: Record<RecoveryCause, string> = {
    crash: `${label} can stay silent for minutes while it replays a large log.`,
    loading: `${label} can stay silent for minutes while it loads a large snapshot.`,
    unknown: `${label} has written nothing new for a while.`,
  };
  return `${why[cause]} Its container is still starting, so the hub keeps waiting.`;
};

/** What Stop costs while a start recovers. */
export const stopHint = (cause: RecoveryCause): string =>
  cause === 'unknown'
    ? 'Stop is safe: its data stays, and the start begins again the next time.'
    : 'Stop is safe: its data stays, and recovery starts over the next time it starts.';

/** The line under a Running tag after a start that recovered, until the instance stops. */
export const recoveredLine = (cause: RecoveryCause, tookMs: number): string => {
  const what: Record<RecoveryCause, string> = {
    crash: 'Recovered after a crash',
    loading: 'Loaded its saved data',
    unknown: 'Started after a long wait',
  };
  return `${what[cause]} · took ${durationWords(tookMs)}`;
};

/** A failed start as the page explains it: the row's line, the two lines above the log, the log. */
export interface FailureWords {
  readonly cause: StartFailureCause;
  /** The row's line, before "· 2 min ago". */
  readonly line: string;
  readonly lead: string;
  readonly next: string;
  /** The container's last lines, oldest first. */
  readonly lines: ReadonlyArray<string>;
  /** The mark after the last line where the hub stopped it at the limit; null for any other end. */
  readonly mark: string | null;
}

const RETRY =
  'Start tries again; Wipe data starts it empty if the saved data itself is the problem.';

/** A failed row's line, before "· 2 min ago": the limit, an exit, or any other failure. */
export const failedLine = (service: string, failure: string): string => {
  const cause = startFailureCause(failure);
  if (cause === 'cap') {
    const slow = recoveryCause(service, failure.split('\n').slice(1));
    return `Still ${slow === 'unknown' ? 'starting' : 'recovering'} at the ${capMinutes} min limit`;
  }
  return cause === 'exited' ? 'Stopped on its own while starting' : 'Failed to start';
};

/** `failure` is the instance's: its reason, then the container's last lines. */
export const failureWords = (label: string, service: string, failure: string): FailureWords => {
  const [reason = '', ...lines] = failure.split('\n');
  const cause = startFailureCause(failure);
  const line = failedLine(service, failure);
  if (cause === 'cap') {
    const slow = recoveryCause(service, lines);
    const verbs: Record<RecoveryCause, string> = {
      crash: 'replaying its log',
      loading: 'loading its saved data',
      unknown: 'starting',
    };
    const again: Record<RecoveryCause, string> = {
      crash: `Start begins the recovery again from the beginning. If the log was still moving, the recovery may need longer than ${capMinutes} minutes.`,
      loading: `Start begins loading again from the beginning. If the log was still moving, loading may need longer than ${capMinutes} minutes.`,
      unknown: 'Start tries again from the beginning.',
    };
    return {
      cause,
      line,
      lead: `${label} was still ${verbs[slow]} when the ${capMinutes}-minute limit ran out, so the hub stopped it. Its data is untouched.`,
      next: again[slow],
      lines,
      mark: `${capMinutes} minutes were up: the hub stopped it here`,
    };
  }
  if (cause === 'exited') {
    return {
      cause,
      line,
      lead: `${label} stopped by itself while starting. The last lines usually say why.`,
      next: RETRY,
      lines,
      mark: null,
    };
  }
  const said = reason.replace(/\.$/, '');
  // the hub's own reasons are sentences ("Its health check failed") and read on after a colon in
  // lower case; a word in capitals (a service's "FATAL") is kept as written
  const joined = /^[A-Z][a-z]/.test(said)
    ? `${said.charAt(0).toLowerCase()}${said.slice(1)}`
    : said;
  return {
    cause,
    line,
    lead: `${label} did not start: ${joined}.`,
    next: RETRY,
    lines,
    mark: null,
  };
};

/**
 * A log line's leading time stamp, set apart in the faint colour and shown without its date, and
 * the line's tone. Copy takes the lines as the container wrote them.
 */
export interface LogLineParts {
  readonly stamp: string;
  readonly rest: string;
  readonly tone: 'plain' | 'error' | 'ready';
}

// Postgres and MySQL ("2026-11-12 09:38:51.204 UTC", "2026-11-12T09:38:51.204Z") and Dragonfly's
// stamp, a severity letter before the date ("I20261112 09:41:02.104318")
const STAMP =
  /^(?:\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?: ?(?:UTC|Z|[+-]\d{2}:?\d{2}))?|(?:I|W|E|F)\d{8} \d{2}:\d{2}:\d{2}(?:\.\d+)?)/;

// the date in front of a time: every line of one start shares it, so the well shows the time alone
const DATE = /^\d{4}-\d{2}-\d{2}[ T]/;

export const logLineParts = (line: string): LogLineParts => {
  const stamp = STAMP.exec(line)?.[0] ?? '';
  let tone: LogLineParts['tone'] = 'plain';
  if (/\b(?:ERROR|FATAL|PANIC)\b|^E\d{8} /.test(line)) {
    tone = 'error';
  } else if (/ready (?:to accept|for) connections/i.test(line)) {
    tone = 'ready';
  }
  return { stamp: stamp.replace(DATE, ''), rest: line.slice(stamp.length), tone };
};
