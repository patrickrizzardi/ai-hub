import * as v from 'valibot';
import { cronProblem, isTimeZone } from '../utils/schedule';
import { IdSchema } from './IdList';
import { queryNumber } from './queryNumber';

/*
 * Scheduled agent starts (card #451): the owner sets up jobs that start an agent on a schedule, and
 * reads what each run did. The contract of the routes in server/transport/http/scheduler.ts; the
 * rules are in server/modules/scheduler and docs/scheduler-api.md. Times are ISO text on the wire.
 *
 * A job has a schedule, read in its own IANA time zone (the client sends the browser's):
 *  - once         `at`, an instant in the future when saved; the job turns itself off after its run.
 *  - hourly       `minute` past every hour.
 *  - everyNHours  every `hours` hours counted from `startAt`.
 *  - daily        `time` (HH:mm) every day.
 *  - weekly       `time` on the `weekdays` (0 Sunday to 6 Saturday).
 *  - monthly      `time` on `dayOfMonth` (1-31, or 'last'); 29-31 in a shorter month runs on its last day.
 *  - cron         `expression`, five fields (minute hour day-of-month month day-of-week).
 * shared/utils/schedule.ts turns a schedule into its next due time, on the server and in the picker.
 *
 * A run is one due time the sweep acted on, or a Run now. Its status is 'ran' (a session was, or
 * will be, started), 'skipped' (the job's previous run was still going or waiting for a place, or
 * the owner's Pause all was on) or
 * 'missed' (the hub was down when it was due). A ran run is `waiting` until a place under the
 * running-agents limit is free, `running` until no session of its dispatch tree is running, then
 * `settled`: its outcome, assumptions, tree totals and Inbox item are written once, at that moment.
 *
 * Outcomes: the agent's closing reply ends with an OUTCOME line (nothingFound, reportedFindings,
 * madeChanges). `unreported` is a reply with no valid line; `failed` is a run that ended in
 * an error, a stop or a stall, or that could not be started. Every settled run but a nothingFound
 * one waits in the Inbox (`inboxState` 'open') until the owner marks it 'read'.
 */

export const scheduleKinds = [
  'once',
  'hourly',
  'everyNHours',
  'daily',
  'weekly',
  'monthly',
  'cron',
] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];

export const runStatuses = ['ran', 'skipped', 'missed'] as const;
export type ScheduledRunStatus = (typeof runStatuses)[number];

export const scheduledOutcomes = [
  'nothingFound',
  'reportedFindings',
  'madeChanges',
  'unreported',
  'failed',
] as const;
export type ScheduledOutcome = (typeof scheduledOutcomes)[number];

// The three outcomes an agent can write; the other two are the hub's.
export const agentOutcomes = ['nothingFound', 'reportedFindings', 'madeChanges'] as const;
export type AgentOutcome = (typeof agentOutcomes)[number];

export const runPhases = ['waiting', 'running', 'settled'] as const;
export type ScheduledRunPhase = (typeof runPhases)[number];

export const inboxStates = ['open', 'read'] as const;
export type ScheduledInboxState = (typeof inboxStates)[number];

export const JOB_NAME_MAX = 120;
export const JOB_BRIEF_MAX = 20_000;
export const EVERY_N_HOURS_MAX = 24 * 90;
export const HISTORY_DEFAULT_LIMIT = 100;
export const HISTORY_MAX_LIMIT = 500;

const TimeSchema = v.pipe(
  v.string(),
  v.regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Must be a time as HH:mm, such as 09:00'),
);

const InstantSchema = v.pipe(
  v.string(),
  v.isoTimestamp('Must be an ISO date and time'),
  v.transform((text) => new Date(text).toISOString()),
);

const WeekdaysSchema = v.pipe(
  v.array(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(6))),
  v.minLength(1, 'Pick at least one day'),
  v.transform((days) => [...new Set(days)].sort((a, b) => a - b)),
);

export const ScheduleSchema = v.variant('kind', [
  v.object({ kind: v.literal('once'), at: InstantSchema }),
  v.object({
    kind: v.literal('hourly'),
    minute: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(59)),
  }),
  v.object({
    kind: v.literal('everyNHours'),
    hours: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(EVERY_N_HOURS_MAX)),
    startAt: InstantSchema,
  }),
  v.object({ kind: v.literal('daily'), time: TimeSchema }),
  v.object({ kind: v.literal('weekly'), time: TimeSchema, weekdays: WeekdaysSchema }),
  v.object({
    kind: v.literal('monthly'),
    time: TimeSchema,
    dayOfMonth: v.union([
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(31)),
      v.literal('last'),
    ]),
  }),
  v.object({
    kind: v.literal('cron'),
    expression: v.pipe(
      v.string(),
      v.trim(),
      v.check((text) => cronProblem(text) === null, 'The expression cannot be used'),
    ),
  }),
]);
export type ScheduleInput = v.InferOutput<typeof ScheduleSchema>;

const TimeZoneSchema = v.pipe(
  v.string(),
  v.check(isTimeZone, 'Must be an IANA time zone, such as Europe/London'),
);

const NameSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(JOB_NAME_MAX));
const BriefSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(JOB_BRIEF_MAX));

// Create: the job's fields. `enabled` defaults to on.
export const ScheduledJobInputSchema = v.object({
  name: NameSchema,
  agentId: IdSchema,
  // null: the run has no project (a scratch folder)
  projectId: v.nullable(IdSchema),
  brief: BriefSchema,
  schedule: ScheduleSchema,
  timeZone: TimeZoneSchema,
  enabled: v.optional(v.boolean(), true),
});
export type ScheduledJobInput = v.InferOutput<typeof ScheduledJobInputSchema>;

// Update: only the fields present change. A new schedule or time zone is sent together.
export const ScheduledJobUpdateSchema = v.pipe(
  v.partial(
    v.object({
      name: NameSchema,
      agentId: IdSchema,
      projectId: v.nullable(IdSchema),
      brief: BriefSchema,
      schedule: ScheduleSchema,
      timeZone: TimeZoneSchema,
      enabled: v.boolean(),
    }),
  ),
  v.check((fields) => Object.keys(fields).length > 0, 'Send at least one field'),
  v.check(
    (fields) => (fields.schedule === undefined) === (fields.timeZone === undefined),
    'Send the schedule and the time zone together',
  ),
);
export type ScheduledJobUpdate = v.InferOutput<typeof ScheduledJobUpdateSchema>;

export const SchedulePreviewInputSchema = v.object({
  schedule: ScheduleSchema,
  timeZone: TimeZoneSchema,
});

// The next PREVIEW_TIMES due times of a schedule from now, as the answer to a preview.
export const PREVIEW_TIMES = 3;
export interface SchedulePreview {
  nextRunAt: Array<string>;
}

export const JobCountsSchema = v.object({
  // every run, skipped and missed included
  runs: v.number(),
  nothingFound: v.number(),
  reportedFindings: v.number(),
  madeChanges: v.number(),
  // unreported and failed runs
  unfinished: v.number(),
  skipped: v.number(),
  missed: v.number(),
  // the mean of totalTokens over the settled ran runs; null with none
  averageTokens: v.nullable(v.number()),
});
export type JobCounts = v.InferOutput<typeof JobCountsSchema>;

// Why the job's last run was skipped: set while the latest run of the job is a skipped one.
export const SkipWarningSchema = v.object({
  runId: v.number(),
  dueAt: v.string(),
  // the run that was still going (null once deleted), and its session when it had started
  blockedByRunId: v.nullable(v.number()),
  blockedBySessionId: v.nullable(v.string()),
  // null when it was still waiting for a place
  blockedByStartedAt: v.nullable(v.string()),
  // why it was skipped when the reason was not a run still going ("Pause all was on"); else null
  reason: v.nullable(v.string()),
});
export type SkipWarning = v.InferOutput<typeof SkipWarningSchema>;

const ScheduleViewSchema = v.variant('kind', [
  v.object({ kind: v.literal('once'), at: v.string() }),
  v.object({ kind: v.literal('hourly'), minute: v.number() }),
  v.object({ kind: v.literal('everyNHours'), hours: v.number(), startAt: v.string() }),
  v.object({ kind: v.literal('daily'), time: v.string() }),
  v.object({ kind: v.literal('weekly'), time: v.string(), weekdays: v.array(v.number()) }),
  v.object({
    kind: v.literal('monthly'),
    time: v.string(),
    dayOfMonth: v.union([v.number(), v.literal('last')]),
  }),
  v.object({ kind: v.literal('cron'), expression: v.string() }),
]);

export const ScheduledJobViewSchema = v.object({
  id: v.number(),
  name: v.string(),
  agentId: v.number(),
  agentName: v.string(),
  projectId: v.nullable(v.number()),
  projectName: v.nullable(v.string()),
  brief: v.string(),
  enabled: v.boolean(),
  schedule: ScheduleViewSchema,
  timeZone: v.string(),
  // null while off, and for a once job that has fired
  nextRunAt: v.nullable(v.string()),
  // a once job that has fired: it ran (or was missed) and turned itself off
  finished: v.boolean(),
  // a run of this job is waiting or running now, with its session once started
  running: v.boolean(),
  runningSessionId: v.nullable(v.string()),
  warning: v.nullable(SkipWarningSchema),
  counts: JobCountsSchema,
  createdAt: v.string(),
  updatedAt: v.string(),
});
export type ScheduledJobView = v.InferOutput<typeof ScheduledJobViewSchema>;

export const ScheduledJobRemovedSchema = v.object({ id: v.number() });
export type ScheduledJobRemoved = v.InferOutput<typeof ScheduledJobRemovedSchema>;

const RunViewFields = {
  id: v.number(),
  // null once the job is deleted: the run stays in History with the names the job last had
  jobId: v.nullable(v.number()),
  jobName: v.string(),
  // the due time this run answers, or the time of Run now
  dueAt: v.string(),
  manual: v.boolean(),
  status: v.picklist(runStatuses),
  // 'ran' only: null for a skipped or missed run
  phase: v.nullable(v.picklist(runPhases)),
  startedAt: v.nullable(v.string()),
  // settled runs: how long the dispatch tree took, startedAt to settledAt; null otherwise
  durationMs: v.nullable(v.number()),
  settledAt: v.nullable(v.string()),
  outcome: v.nullable(v.picklist(scheduledOutcomes)),
  sessionId: v.nullable(v.string()),
  // the dispatch tree: live while not settled, written once at settlement
  agentCount: v.nullable(v.number()),
  totalTokens: v.nullable(v.number()),
  costMicros: v.nullable(v.number()),
  // the largest context any one agent of the tree reached, the agent that reached it and its window
  peakContextTokens: v.nullable(v.number()),
  peakContextWindow: v.nullable(v.number()),
  peakContextAgentName: v.nullable(v.string()),
  // 'skipped' only: the run that was still going
  blockedByRunId: v.nullable(v.number()),
  // 'skipped' only: why, when it was not a run still going ("Pause all was on"); else null
  skipReason: v.nullable(v.string()),
  inboxState: v.nullable(v.picklist(inboxStates)),
};

export const ScheduledRunViewSchema = v.object(RunViewFields);
export type ScheduledRunView = v.InferOutput<typeof ScheduledRunViewSchema>;

// A run whole: the report and the assumptions the agent listed, and why a failed run failed.
export const ScheduledRunDetailSchema = v.object({
  ...RunViewFields,
  assumptions: v.array(v.string()),
  // the agent's closing reply, null before it settled
  report: v.nullable(v.string()),
  error: v.nullable(v.string()),
  agentName: v.string(),
  projectName: v.nullable(v.string()),
});
export type ScheduledRunDetail = v.InferOutput<typeof ScheduledRunDetailSchema>;

// The By job table: counts over a range, one row per job that has runs in it. The runs of deleted
// jobs come as one row per job name, with a null jobId.
export const JobStatsRowSchema = v.object({
  jobId: v.nullable(v.number()),
  jobName: v.string(),
  counts: JobCountsSchema,
});
export type JobStatsRow = v.InferOutput<typeof JobStatsRowSchema>;

export const HistoryQuerySchema = v.object({
  jobId: v.optional(queryNumber('jobId', 1, Number.MAX_SAFE_INTEGER)),
  status: v.optional(v.picklist(runStatuses)),
  outcome: v.optional(v.picklist(scheduledOutcomes)),
  // only runs due at or after this instant (Last 7 days, Last 30 days)
  since: v.optional(InstantSchema),
  // keyset page: runs older than this run, as the previous page's last id
  before: v.optional(queryNumber('before', 1, Number.MAX_SAFE_INTEGER)),
  limit: v.optional(queryNumber('limit', 1, HISTORY_MAX_LIMIT)),
});
export type HistoryQuery = v.InferOutput<typeof HistoryQuerySchema>;

export const StatsQuerySchema = v.object({ since: v.optional(InstantSchema) });

export const InboxQuerySchema = v.object({
  state: v.optional(v.picklist(['open', 'read', 'all']), 'open'),
});

// The Inbox item "Scheduled job": a settled run waiting on the owner.
export type ScheduledInboxItem = ScheduledRunDetail;
