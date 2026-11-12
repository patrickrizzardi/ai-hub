import * as v from 'valibot';
import { claudeModel } from './Claude';
import { runErrorKinds, runOutcomes } from './Run';
import { missExpectedReasons } from './SessionRequest';
import {
  AccountIdQuerySchema,
  TimeZoneSchema,
  UsageRangeSchema,
  UsageSpreadSchema,
  usageRanges,
} from './UsageStats';

/*
 * The Usage page's tabs past Spend (docs/mockups/usage.html, tabEfficiency, tabReliability and
 * tabTrends): how well the signed-in user's agents use the cache, the API and their context, how
 * their runs end, and how each figure moves day by day. Read-only, on one Claude account at a time,
 * with the ranges, the time zone, the account and the figures of UsageStats.ts:
 *
 *   GET /api/v1/usage/tabs/efficiency?view=&range=&tz=&accountId=           UsageEfficiency
 *   GET /api/v1/usage/tabs/reliability?range=&tz=&accountId=                UsageReliability
 *   GET /api/v1/usage/tabs/trends?metric=&split=&range=&tz=&accountId=      UsageTrends
 *
 * The Quality and Waiting tabs, which count cards rather than usage rows, are in UsageCards.ts.
 *
 * A bad view, metric, split, range, tz or accountId is a 400; another user's account, or none, is a
 * 404 (UsageStats.ts, "The account").
 *
 * Where each figure is read from:
 *  - usage            one row per result per model (Usage.ts): tokens, cache reads and writes,
 *                     thinking, web searches, and the result's own durationMs, durationApiMs,
 *                     ttftMs, numTurns and terminalReason. Those five repeat on each model row of a
 *                     result, so they count once, on its lead row: the row with the most tokens,
 *                     whose model is the result's model.
 *  - sessionRequests  one row per API request of a session's main conversation (SessionRequest.ts):
 *                     the 5 minute and 1 hour cache writes and the cache-miss detector's verdict.
 *                     Requests of the CLI's own sub-agents inside a session are not recorded, and
 *                     neither are sessions from before the table, so request figures cover main
 *                     conversations only.
 *  - runs             one row per run the hub started (Run.ts): outcome, error kind, start and end.
 *  - sessions         the agent (agentId), and the context fill after the latest response.
 *  - toolCalls        one row per tool call of a session's main conversation (UsageTools.ts), for
 *                     Efficiency's time in tools.
 *
 * Units, as in UsageStats.ts: a run of the Efficiency and Trends tabs is a session with usage in the
 * range on the account, and belongs to the agent in sessions.agentId; a run of the Reliability tab
 * is a row of runs (one message to the agent's closing reply) and belongs to the range it started
 * in. tokens are input + output + cache reads + cache writes (thinking is inside output). secs are
 * wall time in seconds. Rates are 0 to 1.
 *
 * A stopped generation records no usage (.claude/plans/parked.md, "A stopped generation's tokens
 * and cost are reported as zero"), so the token figures of stopped and interrupted runs read low.
 *
 * Per model: the model of a usage row is its own; of a result, its lead row's; of a run, the model
 * that spent most of its tokens in the range (the first by name on a tie). A request's own model
 * (the family its id names; one naming none counts in no model's row) places only the cache figures
 * read per request: cache writes by lifetime, misses and expected misses. The per-run figures
 * (requests, tokensPerRequest, turns, context, nudged) go by the run, so every request of a run
 * counts on its run's model's row, whichever family the request itself names. So the token figures
 * of the model rows add up to the whole, and so do the run figures, each run counted once.
 *
 * A tile is { value, previous }: the figure in the range and in the range before (null for `all`,
 * and null where a rate or median has nothing to count).
 */

export const efficiencyViews = ['agent', 'model'] as const;
export const trendMetrics = ['tokens', 'time', 'runs', 'findings'] as const;
export const trendSplits = ['agent', 'model'] as const;

export type EfficiencyView = (typeof efficiencyViews)[number];
export type TrendMetric = (typeof trendMetrics)[number];
export type TrendSplit = (typeof trendSplits)[number];

export const RANGE_MESSAGE = 'Must be one of today, week, last, all';

// ?view=&range=&tz=&accountId= on Efficiency
export const UsageEfficiencyQuerySchema = v.object({
  view: v.picklist(efficiencyViews, 'Must be one of agent, model'),
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

// ?range=&tz=&accountId= on Reliability
export const UsageReliabilityQuerySchema = v.object({
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

// ?metric=&split=&range=&tz=&accountId= on Trends
export const UsageTrendsQuerySchema = v.object({
  metric: v.picklist(trendMetrics, 'Must be one of tokens, time, runs, findings'),
  split: v.picklist(trendSplits, 'Must be one of agent, model'),
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

export type UsageEfficiencyQuery = v.InferOutput<typeof UsageEfficiencyQuerySchema>;
export type UsageReliabilityQuery = v.InferOutput<typeof UsageReliabilityQuerySchema>;
export type UsageTrendsQuery = v.InferOutput<typeof UsageTrendsQuerySchema>;

// A tile whose figure can be missing (a rate over nothing, a median of nothing).
export const UsageRateTileSchema = v.object({
  value: v.nullable(v.number()),
  previous: v.nullable(v.number()),
});

// A tile with a count: value and previous as UsageTileSchema in UsageStats.ts.
export const CountTileSchema = v.object({ value: v.number(), previous: v.nullable(v.number()) });

/*
 * Where a run or a request happened, for a side panel's list: its session, the card it worked on
 * (the one it verified, else the newest it moved into inProgress; null for none) with the round it
 * verified (null for a worker), and the chat it ran under (the root of its dispatch tree, itself
 * when it is one) with that chat's title (null while untitled).
 */
export const UsagePlaceSchema = v.object({
  sessionId: v.string(),
  task: v.nullable(v.object({ id: v.number(), title: v.string() })),
  round: v.nullable(v.number()),
  chat: v.object({ sessionId: v.string(), title: v.nullable(v.string()) }),
});

export type UsagePlace = v.InferOutput<typeof UsagePlaceSchema>;

/* ---------- Efficiency ---------- */

export const missReasons = [...missExpectedReasons, 'unexplained'] as const;
export type MissReason = (typeof missReasons)[number];

/*
 * The figures of one agent or one model on the Efficiency tab:
 *  - runs, tokens        as on the Spend tab (usage)
 *  - cacheHit            cache reads over input + cache reads + cache writes (usage); null with
 *                        none of the three
 *  - cacheRead           cache read tokens (usage)
 *  - cacheWrite5m, cacheWrite1h  cache write tokens by how long the entry lives (sessionRequests;
 *                        a request from before the API reported the split counts in neither)
 *  - misses, missTokens  requests that missed the cache with no reason the hub knows of
 *                        (sessionRequests.missAlarm), and the tokens they wrote again (missTokens)
 *  - expected            requests that missed for each reason the detector gives
 *                        (sessionRequests.missExpected, counted as in UsageEfficiency.misses)
 *  - requests            API requests: total, and per run over the runs that made at least one
 *                        (sessionRequests); per model, on the run's model's row (see the header)
 *  - tokensPerRequest    each run's request tokens over its requests, spread over those runs
 *                        (sessionRequests: input + output + cache reads + cache writes); per model,
 *                        as requests
 *  - turns               turns the results reported (numTurns, once per result): total, and per run
 *  - thinkingShare       thinking tokens over output tokens (usage); null with no output
 *  - secs, apiSecs       wall time and time on the API (durationMs, durationApiMs, once per
 *                        result). The API time of requests made side by side adds up, so apiSecs
 *                        can pass secs.
 *  - apiShare            apiSecs over secs; null with no wall time
 *  - offApiSecs          secs less apiSecs: time in tools and every other wait together
 *  - toolSecs            time in tools ("In tools"): over the runs (the runs table) that started in
 *                        the range on the account, per run the time at least one of its tool calls
 *                        was running (the union of the calls' intervals, so calls side by side count
 *                        once), added up; the same figure as the Tools tab's tiles.toolMs
 *                        (UsageTools.ts). Per agent, a run's session's agent; per model, the model
 *                        that spent most of the run's own tokens (its session's usage rows from its
 *                        start to the next run's; the first by name on a tie), and a run with no
 *                        usage row counts in no model's row.
 *  - otherWaitSecs       "Other waiting": offApiSecs less toolSecs, never below 0. It reads 0 where
 *                        the two units part (a run started before the range whose results land in
 *                        it, or the other way), and where the API time of requests made side by
 *                        side passes the wall time.
 *  - firstTokenMs        time to the first token of each result (ttftMs, once per result; a result
 *                        that failed reports none), spread over results; null with none
 *  - context             each run's session's context fill after its latest response
 *                        (sessions.contextTokens over contextWindow), spread over the runs that
 *                        have one. It is the session's latest fill, which may be after the range.
 *  - nudged              runs whose session the hub nudged to hand over as its context filled
 *                        (sessions.contextNudgedAt set, whenever it was)
 *  - webSearches         web search requests (usage)
 */
export const EfficiencyFiguresSchema = v.object({
  runs: v.number(),
  tokens: v.number(),
  cacheHit: v.nullable(v.number()),
  cacheRead: v.number(),
  cacheWrite5m: v.number(),
  cacheWrite1h: v.number(),
  misses: v.number(),
  missTokens: v.number(),
  expected: v.record(v.picklist(missExpectedReasons), v.number()),
  requests: v.object({ total: v.number(), perRun: v.nullable(UsageSpreadSchema) }),
  tokensPerRequest: v.nullable(UsageSpreadSchema),
  turns: v.object({ total: v.number(), perRun: v.nullable(UsageSpreadSchema) }),
  thinkingShare: v.nullable(v.number()),
  secs: v.number(),
  apiSecs: v.number(),
  apiShare: v.nullable(v.number()),
  offApiSecs: v.number(),
  toolSecs: v.number(),
  otherWaitSecs: v.number(),
  firstTokenMs: v.nullable(UsageSpreadSchema),
  context: v.nullable(UsageSpreadSchema),
  nudged: v.number(),
  webSearches: v.number(),
});

// A row: the agent's id and name, or the model's name as both.
export const EfficiencyRowSchema = v.object({
  key: v.string(),
  name: v.string(),
  ...EfficiencyFiguresSchema.entries,
});

/*
 * One reason a request wrote the cache again, from the requests of the range (sessionRequests):
 *  - reason        one of the detector's reasons (SessionRequest.ts), or unexplained: a miss above
 *                  the cacheMissTokens setting with none of them (missAlarm)
 *  - requests      requests that missed for it. An expected reason counts a request only when it
 *                  wrote something again: its missTokens above 0, or, for a request with no
 *                  earlier one on its model to compare with (missTokens null), a cache write
 *                  above 0
 *  - tokens        what they wrote again: missTokens, or that cache write where missTokens is null
 *  - perMiss       tokens over requests; null with none
 *  - share         tokens over every cache write token of the range's requests; null with none
 *  - mostFrom      the agent with the most of these requests (the lowest id on a tie); null with
 *                  none, or when only sessions with no agent had them
 */
export const EfficiencyMissSchema = v.object({
  reason: v.picklist(missReasons),
  requests: v.number(),
  tokens: v.number(),
  perMiss: v.nullable(v.number()),
  share: v.nullable(v.number()),
  mostFrom: v.nullable(v.object({ id: v.number(), name: v.string() })),
});

/*
 * One unexpected miss, for an agent's or a model's side panel: when the request was made, the
 * agent of its session (null with none) and the request's model (null when its id names no
 * family), the tokens it wrote again, and where it happened.
 */
export const EfficiencyAlarmSchema = v.object({
  at: v.string(),
  agentId: v.nullable(v.number()),
  model: v.nullable(v.enum(claudeModel)),
  tokens: v.number(),
  place: UsagePlaceSchema,
});

export const contextBands = ['under25', '25to50', '50to75', '75to85', '85up'] as const;

/*
 * What GET /usage/tabs/efficiency answers:
 *  - tiles.cacheHit     cacheHit over every usage row
 *  - tiles.misses       unexpected misses, with tiles.missTokens the tokens they wrote again (this
 *                       range's only; the change is in misses)
 *  - tiles.apiShare     apiShare over every result
 *  - tiles.firstTokenMs the median time to first token over every result
 *  - rows               per agent or per model by `view`, most tokens first
 *  - noAgent            (view agent) the runs of sessions with no agent, which no row holds, so
 *                       rows' tokens with noAgent's add up to the Tokens tile; null for view model
 *  - time               wall time and time on the API over every result, and time in tools over every
 *                       run (toolSecs, as above): the "Where wall time went" panel
 *  - misses             every reason, the five expected ones in the detector's order, then
 *                       unexplained; cacheWrites is the share's whole
 *  - modelMix           tokens by usage row model, most first, with each one's share of the range
 *  - contextBands       runs by the context fill of their session (as context above): under 25%,
 *                       25 to 50%, 50 to 75%, 75 to 85%, 85% and over; a run whose session has no
 *                       fill counts in none
 *  - alarms             the range's unexpected misses, newest first, the newest 200 at most;
 *                       moreAlarms counts the rest
 */
export const UsageEfficiencySchema = v.object({
  view: v.picklist(efficiencyViews),
  range: UsageRangeSchema,
  tiles: v.object({
    cacheHit: UsageRateTileSchema,
    misses: CountTileSchema,
    missTokens: v.number(),
    apiShare: UsageRateTileSchema,
    firstTokenMs: UsageRateTileSchema,
  }),
  rows: v.array(EfficiencyRowSchema),
  noAgent: v.nullable(EfficiencyFiguresSchema),
  time: v.object({ secs: v.number(), apiSecs: v.number(), toolSecs: v.number() }),
  misses: v.array(EfficiencyMissSchema),
  cacheWrites: v.number(),
  modelMix: v.array(
    v.object({ model: v.enum(claudeModel), tokens: v.number(), share: v.number() }),
  ),
  contextBands: v.array(v.object({ band: v.picklist(contextBands), runs: v.number() })),
  alarms: v.array(EfficiencyAlarmSchema),
  moreAlarms: v.number(),
});

export type EfficiencyFigures = v.InferOutput<typeof EfficiencyFiguresSchema>;
export type EfficiencyRow = v.InferOutput<typeof EfficiencyRowSchema>;
export type EfficiencyMiss = v.InferOutput<typeof EfficiencyMissSchema>;
export type EfficiencyAlarm = v.InferOutput<typeof EfficiencyAlarmSchema>;
export type ContextBand = (typeof contextBands)[number];
export type UsageEfficiency = v.InferOutput<typeof UsageEfficiencySchema>;

/* ---------- Reliability ---------- */

/*
 * The runs (the runs table) of one agent, or of sessions with no agent, that started in the range
 * on the account. A run records no account, so it counts on the account its usage rows went to;
 * one with none (it failed or was stopped before its first result) counts on the account its
 * session ran on last (.claude/plans/parked.md, "A run records no account").
 *  - runs            every run that started in the range: the five outcomes plus running add up
 *                    to it
 *  - finished, failed, stalled, stopped, interrupted  runs by outcome (Run.ts)
 *  - running         runs still open
 *  - errorRate       failed and stalled over runs that ended; null with none ended
 *  - stopRate        stopped and interrupted over runs that ended; null with none ended
 *  - runSecs         from a run's start to its end, spread over runs that ended; null with none
 *  - errorKind       its most common error kind among failed and stalled runs (the first in
 *                    runErrorKinds on a tie; null with none classified), and otherKinds how many
 *                    other kinds it had
 */
export const ReliabilityFiguresSchema = v.object({
  runs: v.number(),
  finished: v.number(),
  failed: v.number(),
  stalled: v.number(),
  stopped: v.number(),
  interrupted: v.number(),
  running: v.number(),
  errorRate: v.nullable(v.number()),
  stopRate: v.nullable(v.number()),
  runSecs: v.nullable(UsageSpreadSchema),
  errorKind: v.nullable(v.picklist(runErrorKinds)),
  otherKinds: v.number(),
});

// An agent's row: its id as the key, its name, and its figures.
export const ReliabilityRowSchema = v.object({
  key: v.string(),
  name: v.string(),
  ...ReliabilityFiguresSchema.entries,
});

/*
 * One error kind (runs.errorKind) over the failed and stalled runs of the range: kind null holds
 * those the hub did not classify (failed before it recorded kinds), meaning is
 * runErrorKindMeanings' text (null for kind null), agents the names of the agents it hit (sessions
 * with no agent are left out), lastAt the start of its newest run.
 */
export const ReliabilityErrorKindSchema = v.object({
  kind: v.nullable(v.picklist(runErrorKinds)),
  meaning: v.nullable(v.string()),
  runs: v.number(),
  agents: v.array(v.string()),
  lastAt: v.string(),
});

/*
 * How the runs that ended in the range say they ended, from each run's last result
 * (usage.terminalReason): reason is the SDK's name for it, null for a run with no result (hasResult
 * false: the usage table has no row for it) or one whose result named none (hasResult true).
 * meaning is the page's text (terminalReasonMeanings, NO_RESULT_MEANING for a run with no result),
 * null for a reason it has none for. share is runs over
 * every run that ended; agents counts the agents among them.
 */
export const terminalReasonMeanings: Record<string, string> = {
  completed: 'The agent finished its turn',
  aborted_streaming: 'Stopped while the model was writing',
  aborted_tools: 'Stopped while a tool was running',
  api_error: 'The API returned an error',
  blocking_limit: 'A usage limit blocked the request',
  prompt_too_long: 'The prompt no longer fit the context window',
  malformed_tool_use_exhausted: 'The model’s tool calls kept coming back malformed',
  max_turns: 'The run hit its turn limit',
};

// The page's text for a run with no result.
export const NO_RESULT_MEANING =
  'No result was reported, so the usage table has no row for the run’s last call';

export const ReliabilityTerminalSchema = v.object({
  reason: v.nullable(v.string()),
  hasResult: v.boolean(),
  meaning: v.nullable(v.string()),
  runs: v.number(),
  share: v.number(),
  agents: v.number(),
});

/*
 * A run that ended without finishing, for the side panels: its agent (null with none), when it
 * started and ended, how it ended, its error kind and short error (Run.ts; null on all but failed
 * and stalled runs), and where it ran.
 */
export const ReliabilityRunSchema = v.object({
  agentId: v.nullable(v.number()),
  startedAt: v.string(),
  endedAt: v.string(),
  outcome: v.picklist(runOutcomes),
  errorKind: v.nullable(v.picklist(runErrorKinds)),
  error: v.nullable(v.string()),
  place: UsagePlaceSchema,
});

/*
 * What GET /usage/tabs/reliability answers:
 *  - tiles.ended       runs that started in the range and ended; running those still open (this
 *                      range's only)
 *  - tiles.errorRate, tiles.stopRate  as on a row, over every run
 *  - tiles.runSecsP95  the 95th percentile of run time over every run that ended
 *  - rows              per agent, most runs first; noAgent the runs of sessions with no agent, so
 *                      rows and noAgent add up to every run
 *  - errorKinds        most runs first
 *  - terminalReasons   most runs first
 *  - unfinished        the runs that ended other than finished, newest first, the newest 200 at
 *                      most; moreUnfinished counts the rest
 */
export const UsageReliabilitySchema = v.object({
  range: UsageRangeSchema,
  tiles: v.object({
    ended: CountTileSchema,
    running: v.number(),
    errorRate: UsageRateTileSchema,
    stopRate: UsageRateTileSchema,
    runSecsP95: UsageRateTileSchema,
  }),
  rows: v.array(ReliabilityRowSchema),
  noAgent: ReliabilityFiguresSchema,
  errorKinds: v.array(ReliabilityErrorKindSchema),
  terminalReasons: v.array(ReliabilityTerminalSchema),
  unfinished: v.array(ReliabilityRunSchema),
  moreUnfinished: v.number(),
});

export type ReliabilityFigures = v.InferOutput<typeof ReliabilityFiguresSchema>;
export type ReliabilityRow = v.InferOutput<typeof ReliabilityRowSchema>;
export type ReliabilityErrorKind = v.InferOutput<typeof ReliabilityErrorKindSchema>;
export type ReliabilityTerminal = v.InferOutput<typeof ReliabilityTerminalSchema>;
export type ReliabilityRun = v.InferOutput<typeof ReliabilityRunSchema>;
export type UsageReliability = v.InferOutput<typeof UsageReliabilitySchema>;

/* ---------- Trends ---------- */

/*
 * One bucket of the chart: a day (midnight to midnight in `tz`, so 23 or 25 hours across a clock
 * change), or for `today` an hour, cut to the range at both ends. from and to are ISO, half open.
 *  - value        the metric in it
 *  - parts        the metric per key (an agent's id or a model's name), the ones above 0 only
 *  - noAgent      (split agent) the part of sessions with no agent; 0 for split model
 *  - weekEarlier  the metric in the same stretch 7 days earlier in `tz`; null when that stretch
 *                 starts before the account's first usage row
 */
export const TrendBucketSchema = v.object({
  from: v.string(),
  to: v.string(),
  value: v.number(),
  parts: v.record(v.string(), v.number()),
  noAgent: v.number(),
  weekEarlier: v.nullable(v.number()),
});

/*
 * One agent or model against the range before: value in the range, previous in the range before
 * (null for `all`), change (value - previous) / previous (null with no previous, or 0), share of
 * the range's whole (null when the whole is 0).
 */
export const TrendRowSchema = v.object({
  key: v.string(),
  name: v.string(),
  value: v.number(),
  previous: v.nullable(v.number()),
  change: v.nullable(v.number()),
  share: v.nullable(v.number()),
});

/*
 * What GET /usage/tabs/trends answers. The metric:
 *  - tokens    tokens of the usage rows (usage.createdAt places each)
 *  - time      wall time in seconds of each result (durationMs, once per result, placed by it)
 *  - runs      runs, each in the bucket of its first usage row in the range (the week-earlier
 *              figure counts runs by their first usage row in that stretch)
 *  - findings  findings of finished reviewer runs (taskVerifications with a verdict), placed as
 *              their run is
 * Each figure adds up to the Spend tab's: buckets add up to tiles.total, and rows with noAgent to
 * tiles.total as well.
 *  - size         hour for `today`, day for every other range
 *  - tiles.total       the metric in the range and in the range before (null for `all`)
 *  - tiles.perBucket   total over the number of buckets
 *  - tiles.busiest     the bucket with the most, the earliest on a tie; null when every bucket is 0
 *  - tiles.weekOverWeek  the buckets that have a weekEarlier, added up, against those weekEarlier
 *                      figures added up: (sum - earlier) / earlier; null when earlier is 0
 *  - rows         every agent or model with some of the metric in the range or in the range
 *                 before, most in the range first; a part of a bucket names one of these keys
 *  - noAgent      (split agent) sessions with no agent, as a row's figures; null for split model
 */
export const UsageTrendsSchema = v.object({
  metric: v.picklist(trendMetrics),
  split: v.picklist(trendSplits),
  range: UsageRangeSchema,
  size: v.picklist(['hour', 'day']),
  buckets: v.array(TrendBucketSchema),
  tiles: v.object({
    total: CountTileSchema,
    perBucket: v.number(),
    busiest: v.nullable(v.object({ from: v.string(), to: v.string(), value: v.number() })),
    weekOverWeek: v.nullable(v.number()),
  }),
  rows: v.array(TrendRowSchema),
  noAgent: v.nullable(v.object({ value: v.number(), previous: v.nullable(v.number()) })),
});

export type TrendBucket = v.InferOutput<typeof TrendBucketSchema>;
export type TrendRow = v.InferOutput<typeof TrendRowSchema>;
export type UsageTrends = v.InferOutput<typeof UsageTrendsSchema>;
