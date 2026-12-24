import * as v from 'valibot';

/*
 * The door verdict of a pull request at one head commit (server side in
 * server/modules/doorVerdict/, stored in "prDoorVerdicts", migration 156). The hub computes it and
 * merges nothing, anywhere. Owner only: another user's or a missing project answers 404.
 *
 * GET /api/v1/projects/:id/pulls/:prNumber/door-verdict  DoorVerdictView
 *   Computes the verdict for the pull request's head commit as GitHub has it now (reading GitHub
 *   with the owner's token, and the feature map from the hub's repository), stores it under
 *   (project, pull request, head SHA) and answers it. Asking again for the same head recomputes and
 *   replaces that head's row (CI and drives change under one commit); a new push is a new row and
 *   leaves the older heads' rows as they were. 409 when the head moved while it was being computed
 *   (nothing is stored), 502 when GitHub or the owner's token cannot be read.
 * GET /api/v1/projects/:id/pulls/:prNumber/door-verdicts  DoorVerdictView[], every stored
 *   head of the pull request, newest computed first. Reads only what is stored.
 *
 * Nobody has to ask: the hub's sweep (modules/doorVerdict/sweep.ts) lists the open pull requests of
 * every project on GitHub at start and every 2 minutes, and computes the verdict of each whose head
 * has none, whose labels changed since it was stored, or whose CI had not settled. Every verdict
 * stored, however it was asked for, is pushed to the project's owner as a `pullVerdict` rowUpdated
 * (PullList.ts PullVerdictPush).
 *
 * The same pass keeps one comment on each open GitHub pull request (rules-sync ones excepted)
 * current, written with the owner's GitHub token under their user (modules/proofComment/): the
 * proof page link `<HUB_PUBLIC_URL>/projects/<projectId>/pulls/<prNumber>`, the verdict at the
 * pull request's head with its full head SHA, and the verdict's reasons. The first pass posts it,
 * every later head's verdict edits that same comment, and a pass whose text is unchanged makes no
 * GitHub request. The comment starts with a hidden marker (`<!-- ai-hub:pr-proof project=<id>
 * pr=<n> -->`) and its GitHub id is kept in "prProofComments" (migration 158), with the hash of
 * its text and, after a refused write, GitHub's reason in `failure` (also logged once per change).
 * No comments unless APP_ENV is production and HUB_PUBLIC_URL is an http(s) address with no path;
 * otherwise the reason is logged once.
 * These are the only GitHub writes the verdict code makes; they cannot merge (proofComment/
 * noMerge.test.ts).
 *
 * The sweep is the backup. The hub evaluates one pull request at once (modules/autoMerge/
 * evaluatePull.ts: refresh a stale verdict, keep the proof comment current, then the same release
 * step the sweep runs) when its last missing input arrives: a drive of it finishes, pr_update
 * readyForReview takes it out of draft, or GitHub reports its CI finished. A per-pull-request lock
 * (autoMerge/pullLock.ts) serialises these runs with the sweep's, and the merge re-reads the pull
 * request under it and does nothing for one that is no longer open, is a draft again, or moved
 * to another head or base, so a repeated or racing run never merges or comments twice. A pull
 * request with any check or proof missing is not merged: the decision is autoMergeDecision's, the
 * same one the sweep uses.
 *
 * POST /api/v1/webhooks/github (transport/http/githubWebhook.ts): GitHub's deliveries, the one
 * route with no signed-in user besides sign-up, sign-in and the OAuth callback. The caller is
 * proved by X-Hub-Signature-256, `sha256=` and the hex HMAC-SHA256 of the raw body under the
 * user's webhook secret (secrets kind `webhook`, one per user, made by the hub), compared in
 * constant time; the owners of the projects on the delivery's repository are the candidates.
 * Answers: 401 { error } for a delivery unsigned, signed wrongly or for a repository no project
 * of a signing user has; 202 { status, handled: true } when it starts work, which runs after the
 * answer; 200 { status, handled: false, note } for one the hub does not act on (ping, other
 * events and actions); 405 for every other method. Acted on: check_suite, check_run and
 * workflow_run with action completed (the pull requests open at that head commit are evaluated),
 * pull_request ready_for_review and synchronize (that pull request is evaluated) and closed (its
 * pending merge requests are withdrawn). A repeated delivery is safe. The hub registers the hook
 * itself (modules/githubWebhook/register.ts): in the sweep's pass for every GitHub project whose
 * merge setting is gated or never ask, with the owner's token, at HUB_PUBLIC_URL +
 * /api/v1/webhooks/github (production only), found by its URL and created or repaired only when
 * missing or different; a token without the admin:repo_hook scope is logged once as a clear
 * error that names the scope.
 *
 * Verdicts:
 *   notReady        the project is missing something auto-merge needs (readiness.ts): the pull
 *                   request waits, and no review is asked of the owner, whose one card for the
 *                   project says what to fix. Decided before the doors, so a pull request that
 *                   changes nothing about the doors waits behind the project, and is judged again
 *                   once the project is ready; one that changes `verification.json`, or a file a
 *                   category declares in `defines` (below), is a door and is judged at once
 *   needsChief      a changed file or a label is a one-way door (doors.ts; `verification.json`, a
 *                   file the manifest lists in a category's `defines` (the files that define that
 *                   check: scripts, lint config, called actions, baselines),
 *                   `marketing/` and `.claude/rules/` are), the changed files could not be read
 *                   whole, or whether the project is ready could not be read
 *   wouldAutoMerge  the project is ready, CI is green (at least one check, none failed or pending),
 *                   every check the manifest maps passed, and, when the manifest maps `ui-proof`,
 *                   every feature-map entry (`feature-map.json` at the repository root, read at
 *                   the head SHA) that a changed file touches has its routes visited by a finished
 *                   drive of that head (files no entry maps are not checked and hold no pull request)
 *   noProof         everything else; the reasons name what is missing. A pull request GitHub
 *                   reports as conflicting with its base (mergeable false, state dirty, read with
 *                   the pull request the verdict already reads) is noProof with a `conflict`
 *                   reason, whatever else is true: the author resolves it, and nothing is asked
 *                   of the owner
 * Ready means: `verification.json` at the repository root (read at the head SHA) is valid and
 * every category of verificationCategories.ts is `{ "check": "<CI check name>", "defines":
 * ["<path or glob>", ...] }` or `{ "na": "<reason>" }`; `defines` lists the repository-root-relative
 * files whose change could weaken that check (scripts, lint config, called actions, baselines; a
 * trailing `/` means the folder), each becomes a one-way door ("check definition: <category>"),
 * none may be absolute or hold `..`, a category with none, or an entry matching no file at the head
 * commit (or a file list too long to read whole), is not ready; the base branch requires status checks (classic protection or rulesets)
 * and every mapped check is one of them. Nothing names a tool: each stack's manifest says which of
 * its CI checks enforce which category and which files define each check. A stored verdict records
 * the base branch it was judged against (`baseRef`); a pull request retargeted afterwards is judged
 * again, and pr_merge refuses a verdict judged against a different base. A project that is not ready files no card: its pull requests
 * show "waiting: project not ready" and stay silent.
 * pr_merge consults a fresh verdict (modules/autoMerge/autoMerge.ts): wouldAutoMerge at the
 * head the merge names, on a project whose merge switch is 'gated' (gitApprovals.merge, shared/validation/
 * Project.ts), merges without the owner's approval; a notReady verdict or a draft files nothing
 * (the hub merges it itself later, below); anything else waits for the owner as before.
 * The hub merges by itself (modules/autoMerge/releaseSweep.ts, run by the sweep after its verdicts):
 * in a project whose merge switch is 'gated', every open, non-draft pull request opened by an
 * agent's pr_create (never one opened by a person on GitHub) whose stored verdict at its current
 * head is settled (staleness.ts) is released. wouldAutoMerge is merged through the same runner as
 * pr_merge (one merge of a pull request at a time, so the sweep, pr_merge and an approval never
 * merge twice), a draft never; needsChief becomes one ordinary owner request from the hub (none
 * while one is pending at that head, none at a head whose request the owner rejected, a head that
 * moved withdraws the old one); noProof, like notReady, asks nothing of the owner and withdraws the
 * pending request, waiting for a new head that brings proof or checks; notReady waits,
 * and one pull request per project (the one re-judged longest ago) is re-judged each pass, the rest
 * once it is no longer notReady. pr_create opens every pull request as a draft unless asked
 * otherwise (draft false); pr_update readyForReview is the signal that its work is done. A pull
 * request the hub merges withdraws the pending requests for it and tells the opening session.
 * `ci`, `touchedEntries`, `drives` and `prTitle` are what the verdict read, shown as read; only
 * finished drives count toward the decision. The feature map is `{ entries: [{ id, title, routes: string[], paths: string[] }] }`; `paths` are
 * globs of source files and `routes` app route patterns with `:param` segments.
 */

export const doorVerdicts = ['needsChief', 'wouldAutoMerge', 'noProof', 'notReady'] as const;

export type DoorVerdictKind = (typeof doorVerdicts)[number];

export const doorReasonKinds = [
  'door',
  'diff',
  'ci',
  'map',
  'undrivenEntry',
  'unmappedFile',
  'notReady',
  'conflict',
] as const;

export const DoorReasonSchema = v.object({
  kind: v.picklist(doorReasonKinds),
  text: v.string(),
  // the changed files, labels or feature-map entry ids the reason is about
  subjects: v.array(v.string()),
});

export type DoorReason = v.InferOutput<typeof DoorReasonSchema>;

export const driveStatuses = ['finished', 'abandoned', 'failed'] as const;

const driveKinds = ['script', 'manual'] as const;

export const DriveProofSchema = v.object({
  id: v.string(),
  kind: v.picklist(driveKinds),
  // finished is the only status that proves a route; abandoned and failed are shown, never counted
  status: v.picklist(driveStatuses),
  sessionId: v.nullable(v.string()),
  // ISO text
  startedAt: v.string(),
  endedAt: v.nullable(v.string()),
  // the proof artifact the recording was stored as, null when none was
  artifactId: v.nullable(v.string()),
  // the pages the browser visited, in order
  routes: v.array(v.object({ route: v.string(), at: v.string() })),
});

export type DriveProof = v.InferOutput<typeof DriveProofSchema>;

export const CheckVerdictSchema = v.picklist(['pass', 'fail', 'pending', 'skipped']);

export const CiSummarySchema = v.object({
  checks: v.array(v.object({ name: v.string(), verdict: CheckVerdictSchema })),
  // workflow runs on the head commit not finished yet
  running: v.number(),
});

export type CiSummary = v.InferOutput<typeof CiSummarySchema>;

export const TouchedEntrySchema = v.object({
  id: v.string(),
  title: v.string(),
  // changed files (a rename's old path counted too) matching one of the entry's paths
  fileCount: v.number(),
  // the finished drives that visited one of the entry's routes; empty means undriven
  drivenBy: v.array(v.string()),
});

export type TouchedEntry = v.InferOutput<typeof TouchedEntrySchema>;

export const proofCountsOf = (
  entries: ReadonlyArray<Pick<TouchedEntry, 'drivenBy'>>,
): { driven: number; total: number } | null =>
  entries.length === 0
    ? null
    : {
        driven: entries.filter((entry) => entry.drivenBy.length > 0).length,
        total: entries.length,
      };

export const WaivedKindSchema = v.object({
  id: v.string(),
  reason: v.string(),
});

export type WaivedKind = v.InferOutput<typeof WaivedKindSchema>;

export const DoorVerdictViewSchema = v.object({
  projectId: v.number(),
  prNumber: v.number(),
  // the pull request's title when the verdict was computed, null when GitHub gave none
  prTitle: v.nullable(v.string()),
  // the pull request's description as read with the verdict; null when it has none, or the verdict was stored before the hub kept it
  prBody: v.nullable(v.string()),
  // the changed files' paths (at most the first 500) and how many files changed in all
  changedFiles: v.array(v.string()),
  changedFileCount: v.number(),
  headSha: v.string(),
  baseRef: v.nullable(v.string()),
  verdict: v.picklist(doorVerdicts),
  reasons: v.array(DoorReasonSchema),
  waivedKinds: v.array(WaivedKindSchema),
  // CI as read when the verdict was computed; null when the stored verdict holds none
  ci: v.nullable(CiSummarySchema),
  // every feature-map entry the changed files touch, whatever the verdict (empty when the map is
  // missing or unreadable)
  touchedEntries: v.array(TouchedEntrySchema),
  // every finished, abandoned or failed drive of this pull request at this head, oldest first
  drives: v.array(DriveProofSchema),
  // ISO text
  computedAt: v.string(),
});

export type DoorVerdictView = v.InferOutput<typeof DoorVerdictViewSchema>;
