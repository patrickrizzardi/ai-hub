import * as v from 'valibot';

/*
 * The dry-run door verdict of a pull request at one head commit (server side in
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
 * Verdicts:
 *   needsChief      a changed file or a label is a one-way door (doors.ts), or the changed files
 *                   could not be read whole
 *   wouldAutoMerge  CI is green (at least one check, none failed or pending) and every changed file
 *                   is in a feature-map entry (`feature-map.json` at the repository root, read at
 *                   the head SHA) whose routes a finished drive of that head visited
 *   noProof         everything else; the reasons name what is missing
 * `ci`, `touchedEntries`, `drives` and `prTitle` are what the verdict read, shown as read; only
 * finished drives count toward the decision. The feature map is `{ entries: [{ id, title, routes: string[], paths: string[] }] }`; `paths` are
 * globs of source files and `routes` app route patterns with `:param` segments.
 */

export const doorVerdicts = ['needsChief', 'wouldAutoMerge', 'noProof'] as const;

export type DoorVerdictKind = (typeof doorVerdicts)[number];

export const doorReasonKinds = [
  'door',
  'diff',
  'ci',
  'map',
  'undrivenEntry',
  'unmappedFile',
] as const;

export const DoorReasonSchema = v.object({
  kind: v.picklist(doorReasonKinds),
  text: v.string(),
  // the changed files, labels or feature-map entry ids the reason is about
  subjects: v.array(v.string()),
});

export type DoorReason = v.InferOutput<typeof DoorReasonSchema>;

export const driveStatuses = ['finished', 'abandoned', 'failed'] as const;

export const DriveProofSchema = v.object({
  id: v.string(),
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

export const DoorVerdictViewSchema = v.object({
  projectId: v.number(),
  prNumber: v.number(),
  // the pull request's title when the verdict was computed, null when GitHub gave none
  prTitle: v.nullable(v.string()),
  headSha: v.string(),
  verdict: v.picklist(doorVerdicts),
  reasons: v.array(DoorReasonSchema),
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
