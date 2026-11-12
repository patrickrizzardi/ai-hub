// cspell:words pytest
import * as v from 'valibot';
import {
  AccountIdQuerySchema,
  TimeZoneSchema,
  UsageRangeSchema,
  UsageSpreadSchema,
  usageRanges,
} from './UsageStats';
import { CountTileSchema, RANGE_MESSAGE, UsagePlaceSchema, UsageRateTileSchema } from './UsageTabs';

/*
 * The Usage page's Tools tab (docs/mockups/usage.html, tabToolCalls): which tools the signed-in
 * user's agents call, how long each call takes, and which projects spend the most time running
 * tests. Read-only, on one Claude account at a time, with the ranges, the time zone and the account
 * of UsageStats.ts:
 *
 *   GET /api/v1/usage/tabs/tools?range=&tz=&accountId=      UsageTools
 *
 * A bad range, tz or accountId is a 400; another user's account, or none, is a 404 (UsageStats.ts,
 * "The account").
 *
 * Where each figure is read from:
 *  - toolCalls  one row per tool call of a session's main conversation (migration 98), written from
 *               the session's stored transcript when each run ends (server/modules/usageStats/
 *               toolCapture.ts): the tool's name; its label, the one the session view shows (for
 *               Bash the command's first line, secrets redacted, cut to 120 characters); when the
 *               CLI wrote the call; durationMs, from then to when the CLI wrote its result, so it
 *               includes any wait for the owner's approval; and isError, the result's error flag
 *               (for Bash a command that exited with an error, a grep that found nothing included).
 *               Calls made inside a sub-agent's own conversation are not in the transcript and are
 *               not counted. A call with no result yet is not stored.
 *  - runs       the run a call happened in: the session's run whose start and end hold the call's
 *               start. A call counts in the range its run started in, and on the account that run
 *               ran on (its usage rows' account, else its session's: UsageTabs.ts, Reliability), as
 *               every tab counts runs. A call in no run (from before the runs table, or at a run's
 *               edge) is counted nowhere on this tab.
 *  - sessions   a call's agent (sessions.agentId) and project (sessions.projectId).
 *
 * A test run is a Bash call whose command runs a test suite or the project's checks (server/modules/
 * usageStats/toolClass.ts isTestCommand): bun test, bun run test, npm test, npm run test, yarn test,
 * yarn run test, pytest, jest, vitest, cargo test or go test as words of their own, alone or inside
 * another command (docker compose exec or run, sh -c "…"), or green-check.sh anywhere. It is read
 * from the label, so a command whose test runner sits past the label's 120th character is not one.
 * It counts for the project of the session it ran in, and failed when its result was an error.
 *
 * Times are in milliseconds. A spread is { avg, median, p95 } over the calls of a group, nearest
 * rank as UsageStats.ts says. Rates are 0 to 1.
 *
 * Calls run side by side: several calls of one assistant message each run to their own result, so
 * their times overlap. Every per-call figure (a tool's, a project's, a command's time) is each
 * call's own, so those add up to callMs, the plain sum. toolMs, the time in tools, is per run the
 * time at least one of its calls was running (the union of the calls' intervals), summed over
 * runs. A call belongs to the run its start falls in, and its interval is cut at that run's end
 * (the range's end for a run still open), so a call whose result came after its run ended counts
 * only up to the end: toolMs never passes the runs' wall time (tiles.wallMs), and it is at most
 * callMs, equal to it when no two calls of a run overlap and none outlasts its run.
 */

export const UsageToolsQuerySchema = v.object({
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

export type UsageToolsQuery = v.InferOutput<typeof UsageToolsQuerySchema>;

/*
 * One call, for a side panel's list: when the CLI wrote it (ISO), its session, the session's agent
 * and project (null with none, or another user's), its time, whether its result was an error, and
 * its label whole.
 */
export const UsageToolCallSchema = v.object({
  at: v.string(),
  sessionId: v.string(),
  agent: v.nullable(v.object({ id: v.number(), name: v.string() })),
  project: v.nullable(v.object({ id: v.number(), name: v.string() })),
  ms: v.number(),
  isError: v.boolean(),
  label: v.string(),
});

// A test run for a project's side panel: a call, and where it ran (UsageTabs.ts UsagePlace).
export const UsageTestRunSchema = v.object({
  ...UsageToolCallSchema.entries,
  place: UsagePlaceSchema,
});

/*
 * One project's test runs in the range (projectId null: sessions with no project, name null):
 *  - runs         test runs
 *  - totalMs, ms  their time added up, and spread over them
 *  - slowestMs    the longest one
 *  - failureRate  those whose result was an error, over runs
 *  - share        totalMs over the time of every call of the project's sessions in the range (the
 *                 plain sum, as callMs); null when that is 0
 *  - perBucket    test time per bucket of `buckets`, each test run in the bucket its run started in
 *  - commands     its test commands by testKey (the command without the files and folders it
 *                 names; toolClass.ts testKey), slowest median first: runs, median, slowest
 *  - slowest      its 8 slowest test runs (the earliest call on a tie), newest first
 * A project with calls in the range but no test run has no row.
 */
export const UsageTestProjectSchema = v.object({
  projectId: v.nullable(v.number()),
  name: v.nullable(v.string()),
  runs: v.number(),
  totalMs: v.number(),
  ms: UsageSpreadSchema,
  slowestMs: v.number(),
  failureRate: v.number(),
  share: v.nullable(v.number()),
  perBucket: v.array(v.number()),
  commands: v.array(
    v.object({ key: v.string(), runs: v.number(), medianMs: v.number(), slowestMs: v.number() }),
  ),
  slowest: v.array(UsageTestRunSchema),
});

/*
 * One tool, by its name as the CLI knows it (Bash, Read, mcp__hub__dispatch_agent):
 *  - hub          a hub tool (its name starts with mcp__hub__); else one the CLI brings
 *  - calls        its calls; totalMs and ms their time added up and spread over them
 *  - errorRate    calls whose result was an error, over calls
 *  - share        totalMs over callMs; null when callMs is 0
 *  - slowest      its 8 slowest calls (the earliest on a tie), slowest first
 *  - perAgent     its calls and time per agent (null for sessions with no agent), most time first
 */
export const UsageToolRowSchema = v.object({
  name: v.string(),
  hub: v.boolean(),
  calls: v.number(),
  totalMs: v.number(),
  ms: UsageSpreadSchema,
  errorRate: v.number(),
  share: v.nullable(v.number()),
  slowest: v.array(UsageToolCallSchema),
  perAgent: v.array(
    v.object({
      agent: v.nullable(v.object({ id: v.number(), name: v.string() })),
      calls: v.number(),
      totalMs: v.number(),
    }),
  ),
});

/*
 * One group of Bash commands (toolClass.ts bashGroup: the program and its subcommand, such as git
 * status, docker compose exec, bun run test; a script run through bash is its file name):
 *  - calls, totalMs, ms, errorRate  as a tool's
 *  - slowestLabel  the label of its slowest call (the earliest on a tie)
 *  - latest        its 40 newest calls, newest first; calls is how many it has in all
 */
export const UsageBashRowSchema = v.object({
  group: v.string(),
  calls: v.number(),
  totalMs: v.number(),
  ms: UsageSpreadSchema,
  errorRate: v.number(),
  slowestLabel: v.string(),
  latest: v.array(UsageToolCallSchema),
});

/*
 * What GET /usage/tabs/tools answers:
 *  - size, buckets   hour for `today`, day for every other range; the buckets' bounds (ISO, half
 *                    open, cut to the range), which every perBucket list follows
 *  - tiles.calls     every call of the runs that started in the range, and in the range before
 *  - tiles.toolMs    time in tools (see above: per run the union of its calls' intervals), now and
 *                    in the range before. Efficiency's In tools (UsageTabs.ts toolSecs) is the same
 *                    figure in seconds.
 *  - tiles.callMs    every call's own time added up, the whole the per-tool times add up to
 *  - tiles.wallMs    the wall time of the runs that started in the range, start to end (to the
 *                    range's end for one still open): what toolMs is a share of
 *  - tiles.slowest   the tool with the highest 95th percentile among tools with at least 5 calls
 *                    (the first by name on a tie), with that percentile and its calls; null with none
 *  - tiles.errorRate calls whose result was an error, over calls; null with none
 *  - tests           per project, most test time first
 *  - tools           per tool, most time first
 *  - bash            per group of Bash commands, most time first
 */
export const UsageToolsSchema = v.object({
  range: UsageRangeSchema,
  size: v.picklist(['hour', 'day']),
  buckets: v.array(v.object({ from: v.string(), to: v.string() })),
  tiles: v.object({
    calls: CountTileSchema,
    toolMs: CountTileSchema,
    callMs: v.number(),
    wallMs: v.number(),
    slowest: v.nullable(v.object({ name: v.string(), p95Ms: v.number(), calls: v.number() })),
    errorRate: UsageRateTileSchema,
  }),
  tests: v.array(UsageTestProjectSchema),
  tools: v.array(UsageToolRowSchema),
  bash: v.array(UsageBashRowSchema),
});

export type UsageToolCall = v.InferOutput<typeof UsageToolCallSchema>;
export type UsageTestRun = v.InferOutput<typeof UsageTestRunSchema>;
export type UsageTestProject = v.InferOutput<typeof UsageTestProjectSchema>;
export type UsageToolRow = v.InferOutput<typeof UsageToolRowSchema>;
export type UsageBashRow = v.InferOutput<typeof UsageBashRowSchema>;
export type UsageTools = v.InferOutput<typeof UsageToolsSchema>;
