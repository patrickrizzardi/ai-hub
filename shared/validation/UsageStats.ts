import * as v from 'valibot';
import { sequenceNames } from '../planning/sequences';
import { blockedByValues, taskStatuses } from './Board';
import { claudeEffort, claudeModel } from './Claude';
import { verdicts } from './Verification';

/*
 * The Usage page's REST contract (docs/mockups/usage.html): where the signed-in user's tokens and
 * time went, per agent, chat, task and plan, on one of their Claude accounts at a time. Every
 * answer is the caller's own data only.
 *
 *   GET /api/v1/usage/accounts                                UsageAccounts: the accounts to switch between
 *   GET /api/v1/usage/summary?range=&tz=&accountId=           UsageSummary: the page header and the tiles
 *   GET /api/v1/usage/rows?lens=&range=&tz=&accountId=        UsageRows: one lens's table
 *   GET /api/v1/usage/agents/:agentId?range=&tz=&accountId=   AgentUsageDetail: one agent's runs and findings
 *   GET /api/v1/usage/chats/:sessionId?range=&tz=&accountId=  ChatUsageDetail: a chat's dispatch tree
 *   GET /api/v1/usage/tasks/:taskId?range=&tz=&accountId=     TaskUsageDetail: a task's worker and rounds
 *   GET /api/v1/usage/plans/:planId?range=&tz=&accountId=     PlanUsageDetail: a plan's chats and tasks
 *
 * The account: each Claude account has its own plan limits, so every figure counts the usage rows
 * of one account (usage.accountId) and no other. `accountId` is optional on every read but the
 * accounts list; left out, it is the caller's default account. A malformed one is a 400; one that
 * does not exist or is another user's is a 404, the same answer for both. A caller with no default
 * account (none at all) gets every figure as zero. A session whose runs moved between accounts
 * counts on each with the rows of that account; so a card whose worker ran on one account and
 * whose verifiers ran on the other is a row on each, with that account's part.
 *
 * Read-only: nothing here changes, so no answer is pushed; the page reads again on load, on a
 * range or account change and after every reconnect.
 *
 * Figures, the same in every answer:
 *  - tokens      input + output + cache reads + cache writes of each usage row. Thinking tokens
 *                are already inside output and are never added again.
 *  - secs        each result's wall time (durationMs) summed, in seconds: agent time, so two runs
 *                side by side count twice. A result writes one usage row per model it used, each
 *                repeating its durationMs, so it is counted once, on its lead row (the row with
 *                the most tokens).
 *  - costMicros  the usage rows' costMicros summed: the SDK's estimate at API prices, not a bill
 *  - runs        sessions with at least one usage row in the range
 *
 * A stopped generation records no usage (.claude/plans/parked.md, "A stopped generation's tokens
 * and cost are reported as zero"), so every figure under-counts interrupted runs.
 *
 * Ranges, each half open [from, to), `to` being the time of the request for the open ones:
 *  - today  since local midnight in `tz`; compared with yesterday from midnight to the same time
 *  - week   the account's current weekly limit window: the resetsAt of the account's newest
 *           weekly report that has one, read by now, minus 7 days (a reset already past rolls
 *           forward by whole weeks), up to now; with no such report, the last 7 days. Compared
 *           with the same stretch of the window before.
 *  - last   the 7 days before `week`'s start; compared with the 7 days before that
 *  - all    everything; compared with nothing
 */

export const usageRanges = ['today', 'week', 'last', 'all'] as const;
export const usageLenses = ['agents', 'chats', 'tasks', 'plans'] as const;

export type UsageRangeName = (typeof usageRanges)[number];
export type UsageLens = (typeof usageLenses)[number];

// An IANA time zone name as the browser reports it (Intl's resolvedOptions().timeZone). The server
// also refuses a name its database does not know, with the same 400.
export const TimeZoneSchema = v.pipe(
  v.string(),
  v.minLength(1, 'Must be an IANA time zone, such as Europe/London'),
  v.maxLength(64, 'Must be an IANA time zone, such as Europe/London'),
);

const ACCOUNT_ID_MESSAGE = 'Must be the id of one of your accounts, a positive whole number';

// ?accountId=: one of the caller's accounts (UsageAccounts lists them); left out, the default one.
export const AccountIdQuerySchema = v.optional(
  v.pipe(
    v.string(),
    v.regex(/^[1-9]\d*$/, ACCOUNT_ID_MESSAGE),
    v.transform(Number),
    v.safeInteger(ACCOUNT_ID_MESSAGE),
  ),
);

// ?range=&tz=&accountId= on the summary and every detail
export const UsageQuerySchema = v.object({
  range: v.picklist(usageRanges, 'Must be one of today, week, last, all'),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

// ?lens=&range=&tz=&accountId= on the rows
export const UsageRowsQuerySchema = v.object({
  lens: v.picklist(usageLenses, 'Must be one of agents, chats, tasks, plans'),
  range: v.picklist(usageRanges, 'Must be one of today, week, last, all'),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

export type UsageQuery = v.InferOutput<typeof UsageQuerySchema>;
export type UsageRowsQuery = v.InferOutput<typeof UsageRowsQuerySchema>;

/*
 * The range an answer covers, as ISO times:
 *  - from      null for `all`
 *  - to        the end, exclusive
 *  - previous  the range the tiles compare with, null for `all`
 */
export const UsageRangeSchema = v.object({
  name: v.picklist(usageRanges),
  from: v.nullable(v.string()),
  to: v.string(),
  previous: v.nullable(v.object({ from: v.string(), to: v.string() })),
});

export const UsageTotalsSchema = v.object({
  runs: v.number(),
  tokens: v.number(),
  secs: v.number(),
  costMicros: v.number(),
});

export type UsageRange = v.InferOutput<typeof UsageRangeSchema>;
export type UsageTotals = v.InferOutput<typeof UsageTotalsSchema>;

/* ---------- the accounts ---------- */

/*
 * One of the caller's Claude accounts, for the page's account switch and its account line:
 *  - isDefault     whether it is the default account (the one a read without accountId counts)
 *  - weekResetsAt  ISO, when its current weekly window ends: the end of the `week` range the
 *                  summary would give for it now; null while no weekly report of it has given a
 *                  reset (its week is then the last 7 days)
 * Read once when the page opens and after a reconnect; it changes only when an account is added,
 * renamed or made the default, or a week resets.
 */
export const UsageAccountSchema = v.object({
  id: v.number(),
  name: v.string(),
  isDefault: v.boolean(),
  weekResetsAt: v.nullable(v.string()),
});

// What GET /usage/accounts answers: every account of the caller, oldest first; empty with none.
export const UsageAccountsSchema = v.object({ accounts: v.array(UsageAccountSchema) });

export type UsageAccount = v.InferOutput<typeof UsageAccountSchema>;
export type UsageAccounts = v.InferOutput<typeof UsageAccountsSchema>;

/* ---------- the summary ---------- */

/*
 * One plan-limit window as the account's newest report gave it:
 *  - percent     0 to 100
 *  - resetsAt    ISO, null when the report did not say
 *  - measuredAt  ISO time the hub read the report
 *  - pace        the percent the window reaches at reset if use goes on at the same rate: percent
 *                times the window's length over the part of it that had passed when the report was
 *                read. Null with no resetsAt, with no time elapsed since the window began, or once
 *                the window has reset (the report is stale).
 */
export const UsageWindowSchema = v.object({
  percent: v.number(),
  resetsAt: v.nullable(v.string()),
  measuredAt: v.string(),
  pace: v.nullable(v.number()),
});

/*
 * The account's current week, from its newest weekly report (modules/claude/planLimitHistory.ts
 * currentWeekReport). A row's share of the week is `percent` times the row's tokens over `tokens`.
 *  - percent     the percent the report gave
 *  - tokens      the account's tokens from resetsAt minus 7 days to measuredAt
 *  - resetsAt    ISO, when the week resets
 *  - measuredAt  ISO time the hub read the report
 */
export const WeekReportSchema = v.object({
  percent: v.number(),
  tokens: v.number(),
  resetsAt: v.string(),
  measuredAt: v.string(),
});

/*
 * A weekly report of the account, newest first, for the page's list:
 *  - tokens      the account's tokens from its window's start (resetsAt minus 7 days) to
 *                measuredAt; null with no resetsAt
 *  - tokensPer1  tokens over percent; null with no tokens or a percent of 0
 */
export const UsageReportSchema = v.object({
  id: v.number(),
  percent: v.number(),
  resetsAt: v.nullable(v.string()),
  measuredAt: v.string(),
  tokens: v.nullable(v.number()),
  tokensPer1: v.nullable(v.number()),
});

// A tile's figure in the range and in the previous one (null for `all`).
export const UsageTileSchema = v.object({ value: v.number(), previous: v.nullable(v.number()) });

// Cumulative tokens `hour` hours into a weekly window.
export const UsagePointSchema = v.object({ hour: v.number(), tokens: v.number() });

/*
 * What GET /usage/summary answers, for the one account:
 *  - fiveHour, sevenDay  the account's latest report of each window; null until a run on it
 *                        reported that window
 *  - week                null when the caller has no account to count; otherwise `report` is the
 *                        account's current week (null with no weekly report for the week that has
 *                        not reset yet, or when the week holds no tokens)
 *  - reports             the account's last 14 weekly reports
 *  - tiles               tokens, secs and runs over every run; findings over finished
 *                        verifications (a pass or fail verdict; a 'none' run, or one still going,
 *                        is not finished), and reviews counts those verifications
 *  - weekly              the weekly chart: `start` is the current window's start (the `week`
 *                        range's from); `current` is the cumulative tokens every 3 hours from it
 *                        up to now, plus a last point at now; `previous` the same across the 7 days
 *                        before it (hours 0 to 168). Scale by week.report for percent.
 */
export const UsageSummarySchema = v.object({
  range: UsageRangeSchema,
  fiveHour: v.nullable(UsageWindowSchema),
  sevenDay: v.nullable(UsageWindowSchema),
  week: v.nullable(v.object({ report: v.nullable(WeekReportSchema) })),
  reports: v.array(UsageReportSchema),
  tiles: v.object({
    tokens: UsageTileSchema,
    secs: UsageTileSchema,
    runs: UsageTileSchema,
    findings: UsageTileSchema,
    reviews: UsageTileSchema,
  }),
  weekly: v.object({
    start: v.string(),
    current: v.array(UsagePointSchema),
    previous: v.array(UsagePointSchema),
  }),
});

export type UsageWindow = v.InferOutput<typeof UsageWindowSchema>;
export type WeekReport = v.InferOutput<typeof WeekReportSchema>;
export type UsageReport = v.InferOutput<typeof UsageReportSchema>;
export type UsagePoint = v.InferOutput<typeof UsagePointSchema>;
export type UsageSummary = v.InferOutput<typeof UsageSummarySchema>;

/* ---------- the rows, one shape per lens ---------- */

/*
 * A figure's average, median and 95th percentile over a list of values (runs, results, requests).
 * The percentiles are nearest rank: the median is the smallest value at least half the list
 * reaches, the 95th percentile the smallest at least 95 in 100 reach. Null wherever the list is
 * empty.
 */
export const UsageSpreadSchema = v.object({
  avg: v.number(),
  median: v.number(),
  p95: v.number(),
});

/*
 * Every row: key (the id, as text), name, the four figures, and their spread per run:
 *  - spread.tokens  tokens of one run of the row
 *  - spread.secs    wall time of one run of the row, in seconds (secs as above)
 * A run of a row is a session's part of it: on the agents lens the session's usage in the range,
 * on the others the session's usage the row holds (a session split between two cards is a run of
 * each, with its part of each). An optional extra: the page shows it only when its Columns control
 * turns it on, and a row without it is still a whole row. This server always sends it.
 */
const rowBase = {
  key: v.string(),
  name: v.string(),
  runs: v.number(),
  tokens: v.number(),
  secs: v.number(),
  costMicros: v.number(),
  spread: v.optional(v.object({ tokens: UsageSpreadSchema, secs: UsageSpreadSchema })),
};

/*
 * A reviewer's figures over its verifications of tasks (taskVerifications) whose sessions ran in
 * the range on the account. Finished means a pass or fail verdict was given; a verification that
 * ended without one ('none': it failed, stopped or could not start, and the reason it records is no
 * finding) or is still running is not finished and counts in no figure here; its tokens and time
 * stay in the row's runs, tokens and time. The Quality tab counts the same way.
 *  - findings  findings across finished verifications
 *  - finished  finished verifications
 *  - perRun    findings over finished; null with none finished
 *  - foundAny  the share (0 to 1) of finished verifications with at least one finding; null with
 *              none finished
 *  - rounds    over the tasks it verified in the range, the average number of verifications of
 *              that task it ran (every round, in any range, on any account); null with no task
 */
export const ReviewerFiguresSchema = v.object({
  findings: v.number(),
  finished: v.number(),
  perRun: v.nullable(v.number()),
  foundAny: v.nullable(v.number()),
  rounds: v.nullable(v.number()),
});

/*
 * An agent with runs in the range (sessions.agentId); key is its id:
 *  - model, effort  the agent's defaults (agents table)
 *  - share          its tokens over every token in the range (0 to 1), sessions with no agent
 *                   included in the whole
 *  - spark          its runs per bucket (UsageBuckets), each run counted in the bucket of its
 *                   first usage row in the range
 *  - tokensPerRun, secsPerRun  tokens and secs over runs
 *  - reviewer       null for an agent that never verified a task
 */
export const AgentUsageRowSchema = v.object({
  ...rowBase,
  model: v.enum(claudeModel),
  effort: v.enum(claudeEffort),
  share: v.number(),
  spark: v.array(v.number()),
  tokensPerRun: v.number(),
  secsPerRun: v.number(),
  reviewer: v.nullable(ReviewerFiguresSchema),
});

// The sparkline's buckets: `count` of them, each an hour (today) or a day (every other range),
// starting at `start` (the range's from; for `all`, the account's first usage row, or now with none).
export const UsageBucketsSchema = v.object({
  size: v.picklist(['hour', 'day']),
  start: v.string(),
  count: v.number(),
});

/*
 * A chat: a session with no parent that the Sessions list shows (so never a verifier session), with
 * every session dispatched under it; key is the root session's id. Its figures cover the whole tree.
 *  - name       its title; an untitled chat's is "Chat with <agent>, <day> <month>" from its agent
 *               and the day it started in `tz` ("Chat, 11 Nov" with no agent)
 *  - subAgents  runs in the range other than the root session
 *  - sequence   the planning sequence the chat ran (planSessions), null for any other chat
 *  - status     running while any session of the tree has an open run; stopped when the root's
 *               newest run was stopped; idle otherwise. The hub never ends a session, so there is
 *               no "done": an idle chat shows no chip.
 */
export const chatStatuses = ['running', 'stopped', 'idle'] as const;

export const ChatUsageRowSchema = v.object({
  ...rowBase,
  subAgents: v.number(),
  sequence: v.nullable(v.picklist(sequenceNames)),
  status: v.picklist(chatStatuses),
});

/*
 * A card of the board; key is its id. Its figures are its verifier sessions' whole usage
 * (taskVerifications) and its workers' usage while it was theirs. A card's worker in a stretch of
 * work (from a move into inProgress, needsReview, inReview or blocked until it goes to queued,
 * backlog, parked, done or cancelled) is the agent whose session accepted it from the queue, which
 * only its assignee can do; a stretch with no accept (a leader, a grant holder or the owner moving
 * it into work from backlog, parked, done or cancelled) has no worker and none of its usage goes to
 * the card. The hub records no reassignment, so a card reassigned while in work stays with the
 * agent that accepted it. A worker holds the card from its take (the accept, its own unblock, a
 * fresh session of that agent moving it into inProgress) until the stretch ends or another session
 * of that agent takes it; whoever else moves it in the meantime (the owner answering a block, the
 * hub's time-box wake, a leader sending it back) keeps it in the worker's hands and does not work
 * it. A usage row of a worker counts for the card when the worker
 * held it in inProgress during the row's run (the run whose start and end hold the row; a usage row
 * is written after its turn, so a turn that sent its card to review still counts for it): a move
 * into inProgress of the hold came at or before the row, and the card stayed there until after the
 * run started. A row no run holds counts at its own instant. Where a row's run met several cards,
 * the one whose move into inProgress came last takes it, so a session that worked several cards in
 * turn is split between them, a card handed back takes the turns after the hand-back, and the
 * session's rows of no card are outside any task.
 *  - plan       the plan's title, null for a card of no plan
 *  - rounds     verification rounds started (taskVerifications, in any range, on any account), 0
 *               with none
 *  - findings   findings across its finished verifications (in any range, on any account)
 *  - worker     the name of the agent of the session that took it last, null with none
 *  - status, blockedBy  the card's own (Board.ts); the chips: done is Done, needsReview and
 *               inReview are In review, blocked by patrick is Needs you, the rest show their name
 */
export const TaskUsageRowSchema = v.object({
  ...rowBase,
  plan: v.nullable(v.string()),
  rounds: v.number(),
  findings: v.number(),
  worker: v.nullable(v.string()),
  status: v.picklist(taskStatuses),
  blockedBy: v.nullable(v.picklist(blockedByValues)),
});

/*
 * A plan of the board; key is its id. Its figures are its tasks' (as the Tasks lens counts them)
 * and its planning sessions' trees (planSessions); a usage row of a card of another plan stays with
 * that plan, and one under two planning sessions belongs to the nearer.
 *  - tasks    its cards with runs in the range
 *  - byAgent  its tokens per agent, most first; name null for sessions with no agent
 *  - status   the plan's own (Board.ts); done is Done, anything open is Active
 */
export const PlanUsageRowSchema = v.object({
  ...rowBase,
  tasks: v.number(),
  byAgent: v.array(v.object({ name: v.nullable(v.string()), tokens: v.number() })),
  status: v.picklist(taskStatuses),
});

/*
 * What GET /usage/rows answers, by lens. Rows come most tokens first.
 *  - total     every run in the range, so a lens's tokens, secs and costMicros columns add up to
 *              the total (and its tokens to the Tokens tile) with:
 *  - noAgent   (agents) the runs of sessions with no agent, which no agent row holds
 *  - outside   (chats) the runs of no chat: verifier sessions and what they dispatched;
 *              (tasks, plans) the runs of no task, or of no plan
 * Runs do not add up: a session split between two cards is a run of each.
 */
export const AgentUsageRowsSchema = v.object({
  lens: v.literal('agents'),
  range: UsageRangeSchema,
  buckets: UsageBucketsSchema,
  total: UsageTotalsSchema,
  noAgent: UsageTotalsSchema,
  rows: v.array(AgentUsageRowSchema),
});

export const ChatUsageRowsSchema = v.object({
  lens: v.literal('chats'),
  range: UsageRangeSchema,
  total: UsageTotalsSchema,
  outside: UsageTotalsSchema,
  rows: v.array(ChatUsageRowSchema),
});

export const TaskUsageRowsSchema = v.object({
  lens: v.literal('tasks'),
  range: UsageRangeSchema,
  total: UsageTotalsSchema,
  outside: UsageTotalsSchema,
  rows: v.array(TaskUsageRowSchema),
});

export const PlanUsageRowsSchema = v.object({
  lens: v.literal('plans'),
  range: UsageRangeSchema,
  total: UsageTotalsSchema,
  outside: UsageTotalsSchema,
  rows: v.array(PlanUsageRowSchema),
});

export const UsageRowsSchema = v.variant('lens', [
  AgentUsageRowsSchema,
  ChatUsageRowsSchema,
  TaskUsageRowsSchema,
  PlanUsageRowsSchema,
]);

export type UsageSpread = v.InferOutput<typeof UsageSpreadSchema>;
export type ReviewerFigures = v.InferOutput<typeof ReviewerFiguresSchema>;
export type AgentUsageRow = v.InferOutput<typeof AgentUsageRowSchema>;
export type UsageBuckets = v.InferOutput<typeof UsageBucketsSchema>;
export type ChatUsageRow = v.InferOutput<typeof ChatUsageRowSchema>;
export type TaskUsageRow = v.InferOutput<typeof TaskUsageRowSchema>;
export type PlanUsageRow = v.InferOutput<typeof PlanUsageRowSchema>;
export type AgentUsageRows = v.InferOutput<typeof AgentUsageRowsSchema>;
export type ChatUsageRows = v.InferOutput<typeof ChatUsageRowsSchema>;
export type TaskUsageRows = v.InferOutput<typeof TaskUsageRowsSchema>;
export type PlanUsageRows = v.InferOutput<typeof PlanUsageRowsSchema>;
export type UsageRows = v.InferOutput<typeof UsageRowsSchema>;

/* ---------- the details ---------- */

/*
 * A verification a run was (taskVerifications): its round, its verdict (null while it runs, 'none'
 * when it ended without one) and how many findings it reported.
 */
export const UsageVerificationSchema = v.object({
  round: v.number(),
  verdict: v.nullable(v.picklist([...verdicts, 'none'])),
  findings: v.number(),
});

/*
 * One run of an agent, for its detail:
 *  - at    ISO time of its first usage row in the range
 *  - live  whether the session has a run open now
 *  - chat  the chat it ran under (the root of its dispatch tree; itself when it is one)
 *  - task  the card it worked on: the one it verified, else the one it last held in inProgress (as
 *          its worker, TaskUsageRowSchema); null for a run of no card
 *  - verification  null for a run that verified nothing
 */
export const AgentUsageRunSchema = v.object({
  sessionId: v.string(),
  at: v.string(),
  tokens: v.number(),
  secs: v.number(),
  live: v.boolean(),
  chat: v.object({ sessionId: v.string(), title: v.nullable(v.string()) }),
  task: v.nullable(v.object({ id: v.number(), title: v.string() })),
  verification: v.nullable(UsageVerificationSchema),
});

/*
 * What GET /usage/agents/:agentId answers. Another user's agent, or no such agent, is a 404.
 *  - agent      the agent, whether or not it ran in the range
 *  - row        its row as the agents lens gives it; null when it did not run in the range
 *  - breakdown  its tokens by kind; thinking is part of output, shown on its own
 *  - runs       its runs newest first, the newest 100 at most; moreRuns counts the rest
 *  - findings   its findings across finished verifications in the range, grouped by their exact
 *               text, most first; empty for an agent that is no reviewer
 */
export const AgentUsageDetailSchema = v.object({
  range: UsageRangeSchema,
  agent: v.object({
    id: v.number(),
    name: v.string(),
    model: v.enum(claudeModel),
    effort: v.enum(claudeEffort),
  }),
  row: v.nullable(AgentUsageRowSchema),
  breakdown: v.object({
    input: v.number(),
    output: v.number(),
    cacheRead: v.number(),
    cacheWrite: v.number(),
    thinking: v.number(),
  }),
  runs: v.array(AgentUsageRunSchema),
  moreRuns: v.number(),
  findings: v.array(v.object({ text: v.string(), count: v.number() })),
});

/*
 * A session under a chat or a task: its agent (null once deleted, or for a session of none) with
 * the agent's model and effort, its figures in the range, and whether it has a run open now.
 */
const sessionLine = {
  sessionId: v.string(),
  agentName: v.nullable(v.string()),
  model: v.nullable(v.enum(claudeModel)),
  effort: v.nullable(v.enum(claudeEffort)),
  tokens: v.number(),
  secs: v.number(),
  live: v.boolean(),
};

/*
 * What GET /usage/chats/:sessionId answers: the chat's sessions with runs in the range, as a tree
 * walked depth first, the first created first among siblings. depth 0 is the root; a session whose
 * parent did not run in the range sits at depth 1, under the root. task and verification as on
 * AgentUsageRun. A session that is no chat (it has a parent, or it is a verifier) is a 404, as is
 * another user's.
 */
export const ChatUsageDetailSchema = v.object({
  key: v.string(),
  lines: v.array(
    v.object({
      ...sessionLine,
      parentSessionId: v.nullable(v.string()),
      depth: v.number(),
      task: v.nullable(v.object({ id: v.number(), title: v.string() })),
      verification: v.nullable(UsageVerificationSchema),
    }),
  ),
});

/*
 * What GET /usage/tasks/:taskId answers: its worker sessions (one session usually carries every
 * round) in the order they first took the card, and its verifier sessions by round, oldest round
 * first. Every one is listed whatever the range; its figures are what it spent on this card in the
 * range, 0 for none. findings are the verifier's own texts.
 */
export const TaskUsageDetailSchema = v.object({
  key: v.string(),
  workers: v.array(v.object(sessionLine)),
  rounds: v.array(
    v.object({
      round: v.number(),
      runs: v.array(
        v.object({
          ...sessionLine,
          verdict: v.nullable(v.picklist([...verdicts, 'none'])),
          findings: v.array(v.string()),
        }),
      ),
    }),
  ),
});

/*
 * What GET /usage/plans/:planId answers: its planning sessions oldest first, each with the sequence
 * it ran, its name as a chat row names it, and what its tree spent on the plan in the range (0 for
 * none); and its tasks with runs in the range, most tokens first. The two lists add up to the plan's
 * row.
 */
export const PlanUsageDetailSchema = v.object({
  key: v.string(),
  chats: v.array(
    v.object({
      sessionId: v.string(),
      name: v.string(),
      sequence: v.nullable(v.picklist(sequenceNames)),
      tokens: v.number(),
      secs: v.number(),
    }),
  ),
  tasks: v.array(
    v.object({
      id: v.number(),
      title: v.string(),
      rounds: v.number(),
      tokens: v.number(),
      secs: v.number(),
      status: v.picklist(taskStatuses),
      blockedBy: v.nullable(v.picklist(blockedByValues)),
    }),
  ),
});

export type UsageVerification = v.InferOutput<typeof UsageVerificationSchema>;
export type AgentUsageRun = v.InferOutput<typeof AgentUsageRunSchema>;
export type AgentUsageDetail = v.InferOutput<typeof AgentUsageDetailSchema>;
export type ChatUsageDetail = v.InferOutput<typeof ChatUsageDetailSchema>;
export type TaskUsageDetail = v.InferOutput<typeof TaskUsageDetailSchema>;
export type PlanUsageDetail = v.InferOutput<typeof PlanUsageDetailSchema>;
