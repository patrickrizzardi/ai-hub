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
 * Verdicts:
 *   needsChief      a changed file or a label is a one-way door (doors.ts), or the changed files
 *                   could not be read whole
 *   wouldAutoMerge  CI is green (at least one check, none failed or pending) and every changed file
 *                   is in a feature-map entry (`feature-map.json` at the repository root, read at
 *                   the head SHA) whose routes a finished drive of that head visited
 *   noProof         everything else; the reasons name what is missing
 * The feature map is `{ entries: [{ id, title, routes: string[], paths: string[] }] }`; `paths` are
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

export const DriveProofSchema = v.object({
  id: v.string(),
  artifactId: v.nullable(v.string()),
  routes: v.array(v.string()),
});

export const DoorVerdictViewSchema = v.object({
  projectId: v.number(),
  prNumber: v.number(),
  headSha: v.string(),
  verdict: v.picklist(doorVerdicts),
  reasons: v.array(DoorReasonSchema),
  // the finished drives of this head the verdict read, with their proof artifacts
  drives: v.array(DriveProofSchema),
  // ISO text
  computedAt: v.string(),
});

export type DoorVerdictView = v.InferOutput<typeof DoorVerdictViewSchema>;
