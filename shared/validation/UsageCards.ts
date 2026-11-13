import * as v from 'valibot';
import { taskStatuses } from './Board';
import {
  AccountIdQuerySchema,
  TimeZoneSchema,
  UsageRangeSchema,
  UsageSpreadSchema,
  usageRanges,
} from './UsageStats';
import { CountTileSchema, RANGE_MESSAGE, UsageRateTileSchema } from './UsageTabs';

/*
 * The Usage page's Quality and Waiting tabs (docs/mockups/usage.html, tabQuality and tabWaiting):
 * how often each worker's cards come back from review, what each verifier lens finds, which
 * findings recur against which worker, and where cards wait, on the owner above all. Read-only, on
 * one Claude account at a time, with the ranges, the time zone and the account of UsageStats.ts and
 * the tiles of UsageTabs.ts:
 *
 *   GET /api/v1/usage/tabs/quality?range=&tz=&accountId=     UsageQuality
 *   GET /api/v1/usage/tabs/waiting?range=&tz=&accountId=     UsageWaiting
 *
 * A bad range, tz or accountId is a 400; another user's account, or none, is a 404 (UsageStats.ts,
 * "The account").
 *
 * They count cards (tasks) rather than usage rows, from the board's own records:
 *  - tasks              a card's title, status, blockedBy, plan, createdAt and failedVerifications
 *                       (the verification rounds that failed, written by the hub)
 *  - taskEvents         every status change of a card: when, who (owner, agent or hub) and the note
 *  - taskVerifications  one row per verifier run of a card: its lens, round, verdict and findings
 *  - libraryChanges     the owner's approved changes to an agent, for the definition-change marker
 *
 * Cards have no account of their own. A card belongs to the account its worker's usage ran on: the
 * account holding most of the tokens its workers spent on it (usage rows a worker session wrote
 * while it held the card in inProgress, read over each row's run, by the one rule the Tasks lens
 * attributes them with (UsageStats.ts TaskUsageRowSchema); the lowest account id on a tie), and the
 * caller's default account when its workers spent nothing on it. Every figure of
 * these two tabs counts the cards on the page's account, whole: a verifier run, a finding and a
 * worker's tokens count with their card, whichever account their own usage rows went to.
 *
 * A worker of a card is every agent whose session accepted it from the queue in one of its stretches
 * of work (UsageStats.ts TaskUsageRowSchema: never a leader, the owner or the hub moving it into
 * inProgress), so a card two agents accepted counts in both workers' rows; a card nobody accepted
 * has no worker, and a card reassigned while in work stays with the agent that accepted it.
 *
 * A verifier run is finished when it gave a verdict, pass or fail; a pass with no findings is a run
 * that found nothing. A run that ended without a verdict ('none': it failed, stopped or could not
 * start) reviewed nothing: it is not finished, and the reason it records in its findings is not a
 * finding, so it counts in no finding figure and in no rate over finished runs. It still counts
 * among a lens's runs, and its tokens and time in the lens's, since it spent them. A finding is one
 * entry of the findings of a finished run. Findings are grouped by their exact text, so the same
 * problem worded two ways counts as two.
 *
 * The last four weeks: the account's current weekly window (as the `week` range) and the three
 * 7-day windows before it, oldest first; the newest runs to now.
 */

/* ---------- Quality ---------- */

// ?range=&tz=&accountId= on Quality
export const UsageQualityQuerySchema = v.object({
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

export type UsageQualityQuery = v.InferOutput<typeof UsageQualityQuerySchema>;

/*
 * A card on a worker's side panel: its id and title, its plan's title (null with none), its review
 * rounds and findings (every round counted), its status now, and whether it waits on the owner now
 * (blocked, blockedBy patrick).
 */
export const QualityCardSchema = v.object({
  id: v.number(),
  title: v.string(),
  plan: v.nullable(v.string()),
  rounds: v.number(),
  findings: v.number(),
  status: v.picklist(taskStatuses),
  waitsOnOwner: v.boolean(),
});

/*
 * One worker's rework, over the cards it worked whose first review falls in the range:
 *  - key, name        the agent's id and name
 *  - tasks            those cards
 *  - done             those of them done now
 *  - firstPass        done cards that no verification round failed (failedVerifications 0) over
 *                     done cards; null with none done
 *  - byRound2         done cards with at most one failed round over done cards; null with none done
 *  - needsOwner       cards that wait on the owner now after the review loop gave out: blocked,
 *                     blockedBy patrick, with failedVerifications at VERIFY_FAIL_LIMIT (Board.ts)
 *                     or more, the point past which the hub sends a card up the chain
 *  - rounds           verification rounds per card (taskVerifications), spread over its cards
 *  - findings         findings on its cards, total and spread per card
 *  - toPassSecs       per done card that a round passed, from its first verifier run's start to
 *                     the end of the first round in which every verifier passed; null with none.
 *                     A done card no round passed (its leader accepted it) has no figure.
 *  - workerTokens     tokens this agent's own sessions spent on each card (every account, every
 *                     round of fixes), attributed as the Tasks lens attributes them, total and
 *                     spread per card
 *  - cards            its cards, most rounds first, then most findings, the first 200;
 *                     moreCards counts the rest
 */
export const QualityWorkerSchema = v.object({
  key: v.string(),
  name: v.string(),
  tasks: v.number(),
  done: v.number(),
  firstPass: v.nullable(v.number()),
  byRound2: v.nullable(v.number()),
  needsOwner: v.number(),
  rounds: v.nullable(UsageSpreadSchema),
  findings: v.object({ total: v.number(), perTask: v.nullable(UsageSpreadSchema) }),
  toPassSecs: v.nullable(UsageSpreadSchema),
  workerTokens: v.object({ total: v.number(), perTask: v.nullable(UsageSpreadSchema) }),
  cards: v.array(QualityCardSchema),
  moreCards: v.number(),
});

/*
 * One verifier lens (taskVerifications.lens), over its runs that started in the range on the
 * account's cards:
 *  - lens, agents     the lens and the names of the agents that ran it, by name
 *  - runs             its runs, whatever their verdict; finished those that gave a verdict, pass
 *                     or fail (a 'none' run, or one still going, is not finished)
 *  - findings         its findings
 *  - perRun           findings over finished runs; null with none finished
 *  - foundAny         finished runs with at least one finding over finished runs; null with none
 *  - rounds           per card it reviewed, the rounds it ran up to and including the first it
 *                     passed (all of them when it never passed), averaged over those cards; null
 *                     with none
 *  - inRound1         its findings raised in a card's first round over its findings; null with none
 *  - tokens, secs     its runs' tokens and wall time (the verifier sessions' whole usage, every
 *                     account; secs as in UsageStats.ts)
 *  - tokensPerFinding tokens over findings; null with no finding
 *  - findingsPerMTokens  findings per million tokens; null with no tokens
 *  - common           its findings by text, most raised first (by text on a tie), the first 200;
 *                     moreCommon counts the other texts
 * The hub does not record gate runs (green-check), so no lens has a red rate.
 */
export const QualityLensSchema = v.object({
  lens: v.string(),
  agents: v.array(v.string()),
  runs: v.number(),
  finished: v.number(),
  findings: v.number(),
  perRun: v.nullable(v.number()),
  foundAny: v.nullable(v.number()),
  rounds: v.nullable(v.number()),
  inRound1: v.nullable(v.number()),
  tokens: v.number(),
  secs: v.number(),
  tokensPerFinding: v.nullable(v.number()),
  findingsPerMTokens: v.nullable(v.number()),
  common: v.array(v.object({ text: v.string(), times: v.number() })),
  moreCommon: v.number(),
});

/*
 * A finding one reviewer (a verifier agent) raised more than once in the range against one
 * worker's cards. A finding is raised when its run gives its verdict (taskVerifications.decidedAt).
 * Its history is every raise from the range's start or the last four weeks' start, whichever is
 * earlier, to now (everything for `all`): reading further back would mean working out the account
 * of every card the finding was ever raised on.
 *  - text             the finding, exactly
 *  - reviewer, worker the verifier agent and the worker agent
 *  - times            times it was raised in the range (twice in one run counts twice)
 *  - tasks            different cards it was raised on in the range
 *  - firstAt, lastAt  its first and last raise in the range
 *  - perWeek          times raised in each of the last four weeks, oldest first, whatever the range
 *  - change           the last two weeks' times less the two weeks' before
 *  - definitionChange the newest approved change to the worker's definition (libraryChanges: kind
 *                     agent, update, approved, with definition among its changed fields) decided at
 *                     or after the first raise in its history: when it was decided and the
 *                     change's own reason. Null with none. A definition the owner edited directly
 *                     is not in the library's history, so it shows no marker.
 *  - raised           every raise in its history, newest first: the card, the round and when; the
 *                     newest 200, moreRaised counting the rest
 */
export const RecurringFindingSchema = v.object({
  text: v.string(),
  reviewer: v.object({ id: v.number(), name: v.string() }),
  worker: v.object({ id: v.number(), name: v.string() }),
  times: v.number(),
  tasks: v.number(),
  firstAt: v.string(),
  lastAt: v.string(),
  perWeek: v.array(v.number()),
  change: v.number(),
  definitionChange: v.nullable(v.object({ at: v.string(), reason: v.string() })),
  raised: v.array(
    v.object({
      task: v.object({ id: v.number(), title: v.string() }),
      round: v.number(),
      at: v.string(),
    }),
  ),
  moreRaised: v.number(),
});

/*
 * What GET /usage/tabs/quality answers. A card counts in the range its first review falls in (the
 * start of its first verifier run); the tiles compare with the cards whose first review fell in the
 * range before.
 *  - tiles.firstPass     done cards no round failed over done cards; the change in points is
 *                        (value - previous) x 100
 *  - tiles.done          the done cards it is over
 *  - tiles.roundsPerTask verification rounds per card, averaged over every card
 *  - tiles.findingsPerTask  findings per card, every round counted, averaged over every card
 *  - tiles.reviewToPassSecs the median of toPassSecs (QualityWorker) over every done card
 *  - workers             per worker, most tasks first
 *  - reviewers           per lens, most findings first
 *  - recurring           most times first
 */
export const UsageQualitySchema = v.object({
  range: UsageRangeSchema,
  tiles: v.object({
    firstPass: UsageRateTileSchema,
    done: CountTileSchema,
    roundsPerTask: UsageRateTileSchema,
    findingsPerTask: UsageRateTileSchema,
    reviewToPassSecs: UsageRateTileSchema,
  }),
  workers: v.array(QualityWorkerSchema),
  reviewers: v.array(QualityLensSchema),
  recurring: v.array(RecurringFindingSchema),
});

export type QualityCard = v.InferOutput<typeof QualityCardSchema>;
export type QualityWorker = v.InferOutput<typeof QualityWorkerSchema>;
export type QualityLens = v.InferOutput<typeof QualityLensSchema>;
export type RecurringFinding = v.InferOutput<typeof RecurringFindingSchema>;
export type UsageQuality = v.InferOutput<typeof UsageQualitySchema>;

/* ---------- Waiting ---------- */

// ?range=&tz=&accountId= on Waiting
export const UsageWaitingQuerySchema = v.object({
  range: v.picklist(usageRanges, RANGE_MESSAGE),
  tz: TimeZoneSchema,
  accountId: AccountIdQuerySchema,
});

export type UsageWaitingQuery = v.InferOutput<typeof UsageWaitingQuerySchema>;

/*
 * Where a card's time goes, from its history (taskEvents): each status change starts an interval in
 * the status it moved to, which runs to the card's next change, or to now for its latest. A card's
 * life runs from its first event to done or cancelled, so the time it spends done or cancelled is
 * no status's; a card moved out of done lives again from that move. Blocked splits two ways:
 *  - blockedOwner  a block that the owner's decision ended (the owner's move out of blocked to
 *                  inProgress with an approval or a rejection), or the latest block of a card that
 *                  waits on the owner now (blocked, blockedBy patrick)
 *  - blockedLead   every other block: one the lead, the hub or the owner without a decision ended,
 *                  and the latest of a card that waits on its lead now
 * backlog and parked are served so a card's statuses add up to its life in the range.
 */
export const waitStatuses = [
  'queued',
  'inProgress',
  'needsReview',
  'inReview',
  'blockedOwner',
  'blockedLead',
  'backlog',
  'parked',
] as const;

export type WaitStatus = (typeof waitStatuses)[number];

/*
 * A group of cards (a worker's or a plan's), over its cards with life in the range or that
 * reached done in it:
 *  - cards       those cards
 *  - done        those that reached done in the range (a card done twice counts once)
 *  - cycleSecs   per card done in the range, from its creation (tasks.createdAt) to its latest
 *                move to done in the range, spread over them; null with none
 *  - statuses    per status, the time its cards spent in it within the range, in seconds: total,
 *                and spread per card over every card of the group (a card that spent none counts
 *                as 0); perCard is null only for a group with no card
 */
const StatusTimeSchema = v.object({ total: v.number(), perCard: v.nullable(UsageSpreadSchema) });

export const WaitingFiguresSchema = v.object({
  cards: v.number(),
  done: v.number(),
  cycleSecs: v.nullable(UsageSpreadSchema),
  // one entry per waitStatuses
  statuses: v.object({
    queued: StatusTimeSchema,
    inProgress: StatusTimeSchema,
    needsReview: StatusTimeSchema,
    inReview: StatusTimeSchema,
    blockedOwner: StatusTimeSchema,
    blockedLead: StatusTimeSchema,
    backlog: StatusTimeSchema,
    parked: StatusTimeSchema,
  }),
});

/*
 * A card on a group's side panel: its id, title and status now, its cycle time (as cycleSecs; null
 * when it did not reach done in the range) and whether it waits on the owner now.
 */
export const WaitingCardSchema = v.object({
  id: v.number(),
  title: v.string(),
  status: v.picklist(taskStatuses),
  cycleSecs: v.nullable(v.number()),
  waitsOnOwner: v.boolean(),
});

/*
 * A worker's row (key the agent's id, name its name) or a plan's (key the plan's id, name its
 * title, status the plan's status; null on a worker's row), with its figures, and its cards (the
 * longest-lived in the range first, the first 200; moreCards counts the rest).
 */
export const WaitingRowSchema = v.object({
  key: v.string(),
  name: v.string(),
  status: v.nullable(v.picklist(taskStatuses)),
  ...WaitingFiguresSchema.entries,
  list: v.array(WaitingCardSchema),
  moreCards: v.number(),
});

/*
 * A block: one move of a card into blocked, until its next move (or now, while it lasts), that
 * overlaps the range.
 *  - task, plan  the card and its plan's title (null with none)
 *  - on          owner or lead, as blockedOwner and blockedLead above
 *  - reason      the note of the move into blocked: the reason it was given
 *  - at          when it was blocked
 *  - secs        how long it waited, the whole block, not cut to the range
 *  - open        whether it still waits
 */
export const WaitingBlockSchema = v.object({
  task: v.object({ id: v.number(), title: v.string() }),
  plan: v.nullable(v.string()),
  on: v.picklist(['owner', 'lead']),
  reason: v.nullable(v.string()),
  at: v.string(),
  secs: v.number(),
  open: v.boolean(),
});

/*
 * One line of a card's history (taskEvents), oldest first: the move, who made it (actorName is the
 * owner's name, the agent's, 'Hub' for the hub's own, null for a deleted agent) and its note.
 */
export const WaitingEventSchema = v.object({
  fromStatus: v.nullable(v.picklist(taskStatuses)),
  toStatus: v.picklist(taskStatuses),
  actorKind: v.picklist(['owner', 'agent', 'hub']),
  actorName: v.nullable(v.string()),
  note: v.nullable(v.string()),
  at: v.string(),
});

/*
 * What GET /usage/tabs/waiting answers:
 *  - tiles.waitingNow     cards that wait on the owner now, with the one waiting longest: its card,
 *                         since when (its latest move into blocked) and for how long; null with none
 *  - tiles.blockedOnOwnerSecs  card time spent blocked on the owner within the range, added up
 *  - tiles.cycleSecs      the median cycle time (WaitingFigures) of the cards done in the range
 *  - tiles.finished       cards that reached done in the range
 *  - workers              per worker, most cards first; noWorker the cards no agent worked, null
 *                         with none
 *  - plans                per plan, most cards first; noPlan the cards of no plan, null with none
 *  - blocks               every block overlapping the range, longest first, the first 200;
 *                         moreBlocks counts the rest
 *  - histories            the history of every card in blocks, by the card's id
 *  - waitingOnOwner       the cards that wait on the owner now, longest first, the first 200: the
 *                         card, its plan's title, since when, for how long and the reason given
 *  - finishedPerWeek      cards that reached done in each of the last four weeks, oldest first,
 *                         whatever the range (a card done twice in one week counts once)
 */
export const UsageWaitingSchema = v.object({
  range: UsageRangeSchema,
  tiles: v.object({
    waitingNow: v.object({
      cards: v.number(),
      longest: v.nullable(
        v.object({
          task: v.object({ id: v.number(), title: v.string() }),
          since: v.string(),
          secs: v.number(),
        }),
      ),
    }),
    blockedOnOwnerSecs: CountTileSchema,
    cycleSecs: UsageRateTileSchema,
    finished: CountTileSchema,
  }),
  workers: v.array(WaitingRowSchema),
  noWorker: v.nullable(WaitingFiguresSchema),
  plans: v.array(WaitingRowSchema),
  noPlan: v.nullable(WaitingFiguresSchema),
  blocks: v.array(WaitingBlockSchema),
  moreBlocks: v.number(),
  histories: v.record(v.string(), v.array(WaitingEventSchema)),
  waitingOnOwner: v.array(
    v.object({
      task: v.object({ id: v.number(), title: v.string() }),
      plan: v.nullable(v.string()),
      since: v.string(),
      secs: v.number(),
      reason: v.nullable(v.string()),
    }),
  ),
  finishedPerWeek: v.array(v.object({ from: v.string(), to: v.string(), cards: v.number() })),
});

export type WaitingFigures = v.InferOutput<typeof WaitingFiguresSchema>;
export type WaitingCard = v.InferOutput<typeof WaitingCardSchema>;
export type WaitingRow = v.InferOutput<typeof WaitingRowSchema>;
export type WaitingBlock = v.InferOutput<typeof WaitingBlockSchema>;
export type WaitingEvent = v.InferOutput<typeof WaitingEventSchema>;
export type UsageWaiting = v.InferOutput<typeof UsageWaitingSchema>;
