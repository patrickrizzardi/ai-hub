import * as v from 'valibot';
import { modelCallPurpose } from './ModelCall';
import { triggerBy } from './Rule';
import { TimeZoneSchema, UsageRangeSchema, UsageSpreadSchema, usageRanges } from './UsageStats';
import { CountTileSchema, RANGE_MESSAGE, UsageRateTileSchema } from './UsageTabs';

/*
 * The Usage page's Rules and picker tab (docs/mockups/usage.html, tabRules): how the hub's relevance
 * picker is doing (the Haiku call that reads each message and the agent's relevance rules and picks
 * the ones that apply), and what each rule costs and earns. Read-only:
 *
 *   GET /api/v1/usage/tabs/rules?range=&tz=&purpose=      UsagePicker
 *
 * A bad range, tz or purpose is a 400. `purpose` is optional and defaults to relevance, the
 * picker's own purpose (ModelCall.ts modelCallPurpose).
 *
 * The figures belong to the user, not to a Claude account: the picker's calls and a rule's
 * injections are the user's own records, whichever account a session ran on. So this tab takes no
 * `accountId` (the page labels it "Covers both accounts"), and its answer is the same whichever
 * account the page has open.
 *
 * Ranges, each half open [from, to), in the caller's `tz`, which is required as on the other tabs:
 *  - today  since local midnight; compared with yesterday from midnight to the same time
 *  - week   since Monday 00:00 local until now; compared with the same stretch of the week before.
 *           (The other tabs' week is an account's own weekly limit window; with no account to
 *           anchor one, this tab uses the calendar week.)
 *  - last   the whole calendar week before `week`, Monday 00:00 to Monday 00:00; compared with the
 *           week before that
 *  - all    every call the user has; compared with nothing
 *
 * Where each figure is read from:
 *  - modelCalls            one row per picker call (migration 21): outcome (ok, timeout, error),
 *                          timeoutMs (the cap in force), latencyMs, the token columns, estimatedUsd,
 *                          ruleCount (how many rules it was offered), pickedRuleIds, agentId and
 *                          createdAt, which places a call in a range and in a bucket
 *  - rules                 name, trigger (the current one), contentTokens, projectId
 *  - sessionRuleInjections one row per session and rule the rule was sent into (once each), placed
 *                          by its createdAt
 *  - sessions              the agent of a session and its createdAt, for the sessions an ALWAYS rule
 *                          reached
 *  - agentRules, roleRules, agentRoles, agentRuleExclusions and agents
 *                          who carries a rule, through the one resolver the Library uses
 *                          (modules/library/agentLibrary.ts, ItemAgents.ts): by hand, or through a
 *                          role unless the agent excluded it; a project rule is carried by the
 *                          agents attached to its project
 *
 * Words used below:
 *  - answered   a call whose outcome is ok. A timed-out call hit the cap in force and the message
 *               went with no rules; an errored call failed some other way. The three add up to the
 *               calls.
 *  - spread     { avg, median, p95 } as everywhere on the Usage page: the 95th percentile and the
 *               median are nearest rank (the smallest value at least that share of the calls
 *               reach), so the median of an even count is the lower middle value.
 *  - latency    over every call, timeouts included (a timed-out call waits the whole cap).
 *  - tokens     input + cache write + cache read + output as the API reported them. A call that
 *               reported no usage (a timeout, usually) counts as zero.
 *  - estimated dollars  the SDK's estimate from a price table bundled with it, not a bill; summed
 *               over every call that reported one, null when none did. Tokens are the hard numbers.
 *
 * What the data cannot supply: a call records how many rules it was offered (ruleCount), not which,
 * so a rule's own pick rate and the times it was offered are not served; the page shows only how
 * often it was picked. Who carries a rule is who carries it now, not who carried it on the day of a
 * call (the Library keeps no history of links), and a rule's trigger is its current trigger.
 */

export const pickerPurposes = Object.values(modelCallPurpose);

// ?range=&tz=&purpose= on the tab; the purpose defaults to relevance
export const UsagePickerQuerySchema = v.object({
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  purpose: v.optional(
    v.picklist(pickerPurposes, `Must be one of ${pickerPurposes.join(', ')}`),
    modelCallPurpose.RELEVANCE,
  ),
});

export type UsagePickerQuery = v.InferOutput<typeof UsagePickerQuerySchema>;

/* ---------- the picker ---------- */

/*
 * The calls made under one cap (modelCalls.timeoutMs, the longest the message waited for the picker),
 * for each distinct cap among the range's calls, shortest first:
 *  - calls, timedOut  those calls, and those of them that timed out
 *  - timeoutRate      timedOut over calls
 */
export const PickerCapSchema = v.object({
  timeoutMs: v.number(),
  calls: v.number(),
  timedOut: v.number(),
  timeoutRate: v.number(),
});

/*
 * Tokens by kind (modelCalls inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens), and
 * their sum. In PickerPanel.tokensPerAnswered each is an average over answered calls, so the
 * numbers can be fractions.
 */
export const PickerTokensSchema = v.object({
  input: v.number(),
  cacheWrite: v.number(),
  cacheRead: v.number(),
  output: v.number(),
  total: v.number(),
});

/*
 * The picker panel, over the range:
 *  - calls, answered, timedOut, errored  the calls and their outcomes (modelCalls.outcome)
 *  - caps             one entry per cap in force in the range; one entry means the cap did not change
 *  - latencyMs        average and 95th percentile of latencyMs over every call; null with no call
 *  - tokens           the calls' tokens summed, every call
 *  - tokensPerAnswered  the answered calls' tokens averaged over answered calls; null with none
 *  - offered          over answered calls: picked is the rules they picked (the length of
 *                     pickedRuleIds summed), offered the rules they were offered (ruleCount
 *                     summed), rate picked over offered, null when nothing was offered. A call
 *                     that was offered no rule adds nothing to either.
 *  - estimatedUsd     the calls' estimated dollars summed; null when no call reported one
 */
export const PickerPanelSchema = v.object({
  calls: v.number(),
  answered: v.number(),
  timedOut: v.number(),
  errored: v.number(),
  caps: v.array(PickerCapSchema),
  latencyMs: v.object({ average: v.nullable(v.number()), p95: v.nullable(v.number()) }),
  tokens: PickerTokensSchema,
  tokensPerAnswered: v.nullable(PickerTokensSchema),
  offered: v.object({ picked: v.number(), offered: v.number(), rate: v.nullable(v.number()) }),
  estimatedUsd: v.nullable(v.number()),
});

/*
 * One bucket of the calls-per-bucket chart: a local day in `tz` (23 or 25 hours across a clock
 * change), or for `today` an hour, cut to the range at both ends. from and to are ISO, half open.
 */
export const PickerBucketSchema = v.object({
  from: v.string(),
  to: v.string(),
  answered: v.number(),
  timedOut: v.number(),
  errored: v.number(),
});

/*
 * A call whose cap differs from the call before it (the user's previous call of the purpose, by
 * createdAt, even when that one is before the range), so the chart can mark "cap 2.5 s -> 4 s".
 * Derived from the calls themselves, never from a date. A call recorded out of order around a
 * restart can make a change show twice.
 *  - at        the first call at the new cap, ISO
 *  - fromMs, toMs  the cap before and after (modelCalls.timeoutMs)
 *  - bucket    the index into UsagePicker.buckets of the bucket `at` falls in
 */
export const PickerCapChangeSchema = v.object({
  at: v.string(),
  fromMs: v.number(),
  toMs: v.number(),
  bucket: v.number(),
});

/* ---------- per agent ---------- */

/*
 * One of an agent's relevance rules on its side panel: the rule (id, name) and how many of the
 * agent's answered calls in the range picked it. The list holds the relevance rules the agent
 * carries, and also any rule its calls picked in the range that it no longer carries or that came
 * from its project, so the picks add up; most picked first, then by name.
 */
export const PickerAgentRuleSchema = v.object({
  ruleId: v.number(),
  name: v.string(),
  picked: v.number(),
});

/*
 * The agent's calls in the range (modelCalls.agentId). Calls of an agent that has since been
 * deleted have no agent (the key is nulled, migration 21) and make one row with id and name null,
 * so the rows add up to the tiles.
 *  - calls, answered, timedOut, errored, timeoutRate  as in the panel; timeoutRate is timedOut over
 *                       calls
 *  - latencyMs          spread of latencyMs over every call
 *  - tokens             spread of an answered call's tokens; null with none answered
 *  - picksPerCall       rules picked per answered call; null with none answered
 *  - pickedNone         the share of answered calls that picked no rule; null with none answered
 *  - rulesOffered       the relevance rules the agent carries now (the Library's resolver), the
 *                       ones every call is offered; 0 for a deleted agent
 *  - offeredPerCall     the rules its calls were actually offered (ruleCount) averaged over its
 *                       calls, which can differ from rulesOffered when its rules changed in the
 *                       range
 *  - estimatedUsd       as in the panel
 *  - relevanceRules     see PickerAgentRule
 */
export const PickerAgentSchema = v.object({
  id: v.nullable(v.number()),
  name: v.nullable(v.string()),
  calls: v.number(),
  answered: v.number(),
  timedOut: v.number(),
  errored: v.number(),
  timeoutRate: v.number(),
  latencyMs: UsageSpreadSchema,
  tokens: v.nullable(UsageSpreadSchema),
  picksPerCall: v.nullable(v.number()),
  pickedNone: v.nullable(v.number()),
  rulesOffered: v.number(),
  offeredPerCall: v.number(),
  estimatedUsd: v.nullable(v.number()),
  relevanceRules: v.array(PickerAgentRuleSchema),
});

/* ---------- rule effectiveness ---------- */

/*
 * One agent a rule was injected into, for its side panel, with the sessions of that agent it went
 * into (sessionRuleInjections joined to sessions.agentId). agentId and name are null for sessions
 * with no agent.
 */
export const RuleInjectedIntoSchema = v.object({
  agentId: v.nullable(v.number()),
  name: v.nullable(v.string()),
  sessions: v.number(),
});

/*
 * One rule of the user (global and project rules alike), with what it costs and earns in the
 * range:
 *  - id, name, trigger  the rule's, with trigger its current one (Rule.ts triggerBy)
 *  - globs              (GLOB) the patterns that fire it (rules.trigger); empty for the others
 *  - projectId          the project a project rule belongs to; null for a global rule
 *  - tokens             what the rule costs each time it is sent (rules.contentTokens); null until
 *                       the hub has measured it
 *  - carriedBy          the agents that carry it now, by name (the Library's resolver, so roles and
 *                       exclusions count; for a project rule, the agents attached to its project);
 *                       `agents` is their number
 *  - picked             (RELEVANCE) picker calls in the range that picked it; null for the others.
 *                       A call counts once for a rule it picked.
 *  - injected           (GLOB, RELEVANCE) sessions it was sent into in the range
 *                       (sessionRuleInjections.createdAt), once per session; null for ALWAYS, which
 *                       is in the prompt from the start and is never injected
 *  - alreadySent        (RELEVANCE) picks for a session that already had the rule, so nothing was
 *                       sent again: picked less injected, never below 0; null for the others
 *  - sessions           sessions it reached in the range. For an ALWAYS rule, every session created
 *                       in the range (sessions.createdAt) by an agent that carries it (for a
 *                       project rule, every session created in the project); for the others its
 *                       injections
 *  - tokensAdded        tokens times sessions; null while tokens is null. After a session's first
 *                       request they are mostly cache reads.
 *  - injectedInto       the agents it was injected into in the range with the sessions of each,
 *                       most first; empty for ALWAYS
 */
export const RuleEffectSchema = v.object({
  id: v.number(),
  name: v.string(),
  trigger: v.picklist(Object.values(triggerBy)),
  globs: v.array(v.string()),
  projectId: v.nullable(v.number()),
  tokens: v.nullable(v.number()),
  carriedBy: v.array(v.object({ id: v.number(), name: v.string() })),
  agents: v.number(),
  picked: v.nullable(v.number()),
  injected: v.nullable(v.number()),
  alreadySent: v.nullable(v.number()),
  sessions: v.number(),
  tokensAdded: v.nullable(v.number()),
  injectedInto: v.array(RuleInjectedIntoSchema),
});

/*
 * What GET /usage/tabs/rules answers:
 *  - purpose      the purpose of call the figures cover
 *  - tiles        each in the range and in the range before (null for `all`):
 *      calls            the picker calls, with answeredShare the share answered
 *      timedOut         timed out over calls. When more than one cap was in force in the range,
 *                       `caps` holds each cap's rate (the panel's caps); empty with one cap or none.
 *      latencyMs        average and 95th percentile over every call
 *      picksPerCall     rules picked per answered call
 *      tokens           the calls' tokens summed, every call (the session-naming view's tile)
 *      pickedNone       the share of answered calls that picked no rule
 *  - panel        the picker panel
 *  - size, buckets  hour for `today`, day for every other range; the buckets in order, one for each
 *                 (an empty list for `all` with no call)
 *  - capChanges   the cap changes in the range, oldest first
 *  - agents       one row per agent with calls in the range, most calls first (then by name); a row
 *                 with id null holds the calls of deleted agents
 *  - rules        every rule the user has, most tokens added first (those with none last), then by
 *                 name
 *  - neverPicked  the ids of RELEVANCE rules no answered call in the range picked, in the order of
 *                 `rules`; the page names the agents each is offered to from carriedBy
 *  - alwaysByTokens  the ids of ALWAYS rules, most tokens added first
 */
export const UsagePickerSchema = v.object({
  purpose: v.picklist(pickerPurposes),
  range: UsageRangeSchema,
  tiles: v.object({
    calls: v.object({ ...CountTileSchema.entries, answeredShare: UsageRateTileSchema }),
    timedOut: v.object({ ...UsageRateTileSchema.entries, caps: v.array(PickerCapSchema) }),
    latencyMs: v.object({ average: UsageRateTileSchema, p95: UsageRateTileSchema }),
    picksPerCall: UsageRateTileSchema,
    tokens: UsageRateTileSchema,
    pickedNone: UsageRateTileSchema,
  }),
  panel: PickerPanelSchema,
  size: v.picklist(['hour', 'day']),
  buckets: v.array(PickerBucketSchema),
  capChanges: v.array(PickerCapChangeSchema),
  agents: v.array(PickerAgentSchema),
  rules: v.array(RuleEffectSchema),
  neverPicked: v.array(v.number()),
  alwaysByTokens: v.array(v.number()),
});

export type PickerCap = v.InferOutput<typeof PickerCapSchema>;
export type PickerTokens = v.InferOutput<typeof PickerTokensSchema>;
export type PickerPanel = v.InferOutput<typeof PickerPanelSchema>;
export type PickerBucket = v.InferOutput<typeof PickerBucketSchema>;
export type PickerCapChange = v.InferOutput<typeof PickerCapChangeSchema>;
export type PickerAgentRule = v.InferOutput<typeof PickerAgentRuleSchema>;
export type PickerAgent = v.InferOutput<typeof PickerAgentSchema>;
export type RuleInjectedInto = v.InferOutput<typeof RuleInjectedIntoSchema>;
export type RuleEffect = v.InferOutput<typeof RuleEffectSchema>;
export type UsagePicker = v.InferOutput<typeof UsagePickerSchema>;
