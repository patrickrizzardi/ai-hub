import type { Optional } from '../utils/Optional';
import * as v from 'valibot';
import { queryNumber } from './queryNumber';

/*
 * runs (migration 34): one row per run of a session, a run being one message to the agent's closing
 * reply as the hub counts it (the server code calls it a turn). An interrupt ends the running run as
 * interrupted and starts the next as a new row; a message sent into a running run starts none.
 * Written when the run starts and closed when it ends (server/modules/sessions/runLog.ts).
 *
 *  - runId          the run's own uuid, the same one its API requests carry (sessionRequests.runId)
 *  - endedAt        null while the run is open
 *  - outcome        null while the run is open, then how it ended:
 *                   finished     the agent wrote its closing reply
 *                   failed       an error ended it; `error` says what, in the words the client's
 *                                error event carried, and a hub restart mid-run closes it this way
 *                   stopped      a cancel stopped it: the user's, or stop_agent
 *                   interrupted  an interrupt stopped it to start the next run
 *                   stalled      the hub's stall watchdog stopped it
 *  - error          for a failed run only: a short message safe to show, never internals
 *  - reply          the agent's closing reply (its last answer block), what a wait or a wake-up
 *                   reports; empty when it wrote none, null while open. Cut to REPLY_MAX_LENGTH
 *                   characters, with replyTruncated true when it was cut.
 */

export const runOutcomes = ['finished', 'failed', 'stopped', 'interrupted', 'stalled'] as const;

export const RunOutcomeSchema = v.picklist(runOutcomes);

export type RunOutcome = v.InferOutput<typeof RunOutcomeSchema>;

export const REPLY_MAX_LENGTH = 32_000;

export const RunSchema = v.object({
  id: v.number(),
  runId: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  userId: v.number(),
  startedAt: v.date(),
  endedAt: v.nullable(v.date()),
  outcome: v.nullable(RunOutcomeSchema),
  error: v.nullable(v.string()),
  reply: v.nullable(v.pipe(v.string(), v.maxLength(REPLY_MAX_LENGTH))),
  replyTruncated: v.boolean(),
});

export type RunAttributes = v.InferOutput<typeof RunSchema>;

export type RunCreationAttributes = Optional<
  RunAttributes,
  'id' | 'endedAt' | 'outcome' | 'error' | 'reply' | 'replyTruncated'
>;

/*
 * GET /api/v1/sessions/:id/runs?limit=<1..1000, default 200>&after=<id>: the session's runs, newest
 * first. `after` is the id of the oldest run a client holds, so asking again with the last id it got
 * returns the runs before that one, and an empty page means it has them all. Ids grow in the order
 * the runs started.
 */
export const SESSION_RUNS_DEFAULT_LIMIT = 200;
export const SESSION_RUNS_MAX_LIMIT = 1000;

export const SessionRunsQuerySchema = v.object({
  limit: v.optional(queryNumber('limit', 1, SESSION_RUNS_MAX_LIMIT)),
  after: v.optional(queryNumber('after', 1, Number.MAX_SAFE_INTEGER)),
});

// One run as the route returns it: the row without its session and owner, times as ISO text, and
// runMs, how long it ran (null while it is still open).
export const RunViewSchema = v.object({
  ...v.omit(RunSchema, ['sessionId', 'userId', 'startedAt', 'endedAt']).entries,
  startedAt: v.string(),
  endedAt: v.nullable(v.string()),
  runMs: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
});

export const SessionRunsSchema = v.object({
  runs: v.array(RunViewSchema),
});

export type RunView = v.InferOutput<typeof RunViewSchema>;
export type SessionRuns = v.InferOutput<typeof SessionRunsSchema>;
