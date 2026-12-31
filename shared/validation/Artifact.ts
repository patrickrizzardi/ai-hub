import * as v from 'valibot';
import { TriggerPathSchema } from './Board';
import { IdSchema } from './IdList';
import { TEXT_EDIT_CALL_MAX, TextEditSchema } from './TextEdit';
import { POSITIVE_INTEGER_PATTERN } from '../utils/patterns';

/*
 * Artifacts (migrations 121, 123 and 153; server/modules/artifacts/): one artifact is a set of
 * labelled frames an agent made, each frame an HTML or markdown page (the viewer calls them
 * versions and shows them as tabs or side by side). The artifact keeps every
 * version it has had and the marks the owner drew on its frames. A frame's content lives in
 * revisions: one per version in which that frame changed. Frame F at version N is F's newest
 * revision with version <= N; it is absent at N when it has none or that revision is a removal.
 * Frame `position` is the tab order. Every agent of the user may read
 * and update any of the user's artifacts (the always-on hub tools artifact_create, artifact_update
 * and artifact_read, Claude.ts alwaysOnHubTools); the owner sees them all. An artifact of another
 * user answers 404 like a missing one. The link is `/artifacts/<id>`.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /artifacts?projectId=<id>|none   ArtifactView[] (no content), unarchived only, newest
 *                                           edit first; with no projectId, every project and none
 *   GET    /sessions/:id/artifacts          ArtifactView[], same shape and order: the artifacts made
 *                                           by the session and by every session below it at any
 *                                           depth, and by its hand-off chain (the sessions it was
 *                                           handed off to or replaced, and the ones that did that
 *                                           to it) with theirs; 404 for a session that is not the
 *                                           caller's. Its length is the count.
 *   GET    /artifacts/:id?version=N         ArtifactDetailView: the row, `version` (the latest when
 *                                           left out), `versions`, `frames` as of that version
 *                                           (content included) and every mark of
 *                                           every version, oldest first. A deleted mark is left
 *                                           out, except a tombstone: one that was sent to an agent
 *                                           and whose deletion is not sent yet (change 'deleted').
 *                                           `change` is what the next send carries for the mark:
 *                                           'new', 'changed' (`sent` holds what the agent last
 *                                           read), 'deleted' or null. An archived artifact is
 *                                           readable here.
 *   POST   /artifacts/:id/marks             201 ArtifactMarkView; ArtifactMarkInputSchema; the frame
 *                                           must exist at the mark's version, else 404
 *   PATCH  /artifacts/:id/marks/:markId     200 ArtifactMarkView; MarkEditBodySchema (comment, a
 *                                           redrawn shape of the same type, or both); 409 for a
 *                                           mark that was deleted, 400 for a shape of another type
 *   DELETE /artifacts/:id/marks/:markId     200 ArtifactMarkView with deletedAt set. Soft: the row
 *                                           and its number stay. Deleting a deleted mark answers
 *                                           it again
 *   POST   /artifacts/:id/marks/:markId/undelete
 *                                           200 ArtifactMarkView; 409 after 10 s, once the deletion
 *                                           was sent to an agent, or for a mark a viewer deleted
 * Socket: rowUpdated kind `artifact` (ArtifactView, with its latestVersion) when an agent creates
 * or updates an artifact; an open viewer reloads over GET. The owner's
 * chat message that carries `artifactId` (Socket.ts) takes the artifact's unsent marks, listed
 * grouped by frame label.
 *
 * Proof artifacts (migration 153, modules/artifacts/proof/): a frame of kind `video`, `screenshot` or `api-exchanges`
 * is written only by the hub's recordProof, never by an agent tool or a route; its `content` is the
 * id of its media file, served by GET /api/v1/media/proof/:mediaId on the media listener (owner
 * only, Range supported). The detail's `proof` carries the session, the time recorded and the PR
 * head SHA; it is null for an artifact an agent made. Only the latest proof per PR is kept, and a
 * proof is deleted PROOF_RETENTION_DAYS after its PR closed, or after it was recorded when it has no PR.
 *
 * Coordinates of a mark are in pixels of its frame's own document (the iframe's page, not the hub
 * window) at the width it was drawn. A page that centres or reflows its content moves under them, so
 * a mark drawn on an element also records that element's top-left in the same pixels (`shape.anchor`):
 * the viewer finds the element again by `elementSelector` and `elementSnippet` and moves the mark by
 * how far the element's top-left has moved. A mark with no anchor, or whose element is gone, stays
 * at its pixels. A mark stays pinned to `version`, the version it was drawn on, and to `frameId`.
 */

export const textFrameKinds = ['html', 'markdown'] as const;
export type TextFrameKind = (typeof textFrameKinds)[number];

export const repoFrameKind = 'repo';

export const artifactKinds = [...textFrameKinds, repoFrameKind] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

export const hubFrameKinds = ['video', 'screenshot', 'api-exchanges'] as const;
export type HubFrameKind = (typeof hubFrameKinds)[number];

export const frameKinds = [...artifactKinds, ...hubFrameKinds] as const;
export type FrameKind = (typeof frameKinds)[number];

export const isHubFrameKind = (kind: FrameKind): kind is HubFrameKind =>
  (hubFrameKinds as ReadonlyArray<FrameKind>).includes(kind);

export const PROOF_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const PROOF_SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
export const PROOF_API_EXCHANGES_MAX_BYTES = 4 * 1024 * 1024;
export const PROOF_RETENTION_DAYS = 30;

export const markShapeTypes = ['circle', 'arrow', 'freehand', 'pin'] as const;
export type MarkShapeType = (typeof markShapeTypes)[number];

// The content of one frame in one version, in bytes of UTF-8 (the database checks the same bound).
export const ARTIFACT_CONTENT_MAX_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_TITLE_MAX = 200;
// The page width a new frame is drawn at in the side-by-side view, in CSS px.
export const FRAME_WIDTH_DEFAULT = 1280;
export const FRAME_LABEL_MAX = 200;
// the most frames one artifact_create call makes, or one artifact_update call adds, updates or
// removes, each
export const ARTIFACT_FRAME_CALL_MAX = 50;
export const MARK_POINTS_MAX = 5000;
export const MARK_COMMENT_MAX = 5000;
export const MARK_SELECTOR_MAX = 1000;
export const MARK_SNIPPET_MAX = 200;

export const ArtifactKindSchema = v.picklist(artifactKinds);
export const TextFrameKindSchema = v.picklist(textFrameKinds);
export const FrameKindSchema = v.picklist(frameKinds);

export const ArtifactTitleSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'A title is required'),
  v.maxLength(ARTIFACT_TITLE_MAX, `A title can be at most ${ARTIFACT_TITLE_MAX} characters`),
);

const textEncoder = new TextEncoder();

export const ArtifactContentSchema = v.pipe(
  v.string(),
  v.check((content) => content.trim() !== '', 'The content cannot be empty'),
  v.check(
    (content) => textEncoder.encode(content).length <= ARTIFACT_CONTENT_MAX_BYTES,
    'The content can be at most 2 MB',
  ),
);

// The exact-text edits of one frame's content (artifact_update `edits`, shared/validation/TextEdit.ts).
// The result of all the edits is held to ArtifactContentSchema.
export const ArtifactEditListSchema = v.pipe(
  v.array(TextEditSchema),
  v.minLength(1, 'Give at least one edit'),
  v.maxLength(TEXT_EDIT_CALL_MAX, `At most ${TEXT_EDIT_CALL_MAX} edits per frame`),
);

export const ArtifactFrameLabelSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'A label is required'),
  v.maxLength(FRAME_LABEL_MAX, `A label can be at most ${FRAME_LABEL_MAX} characters`),
);

export const REPO_REF_MAX = 200;

// What an agent gives for a repo-linked frame: the file of a project's repository, at a branch, tag or
// sha; a ref left out follows the project's default branch.
export const RepoLinkInputSchema = v.strictObject({
  projectId: IdSchema,
  path: TriggerPathSchema,
  ref: v.optional(
    v.nullable(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(REPO_REF_MAX))),
  ),
});

export type RepoLinkInput = v.InferOutput<typeof RepoLinkInputSchema>;

// A repo frame as of the read: the link as stored and what it resolved to now. `sha` is null when
// the ref named no commit, and `problem` says why the file is not shown; `content` is then ''.
export const ArtifactFrameRepoSchema = v.object({
  projectId: v.nullable(v.number()),
  projectName: v.nullable(v.string()),
  path: v.string(),
  ref: v.nullable(v.string()),
  sha: v.nullable(v.string()),
  problem: v.nullable(v.string()),
});

export type ArtifactFrameRepoView = v.InferOutput<typeof ArtifactFrameRepoSchema>;

// A frame as of one version of its artifact: that version's label, kind and content, and the page
// width the side-by-side view draws it at (FRAME_WIDTH_DEFAULT; only frames migration 123 took
// from a board have another).
export const ArtifactFrameSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  label: v.string(),
  kind: FrameKindSchema,
  content: v.string(),
  // the repo link of a repo frame, null for any other
  repo: v.nullable(ArtifactFrameRepoSchema),
  width: v.number(),
  // the frame's tab order, from 0
  position: v.number(),
});

export type ArtifactFrameView = v.InferOutput<typeof ArtifactFrameSchema>;

const artifactSharings = ['public', 'email', 'none'] as const;
export type ArtifactSharing = (typeof artifactSharings)[number];

export const ArtifactSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  userId: v.number(),
  // null for an artifact with no project
  projectId: v.nullable(v.number()),
  title: v.string(),
  // who made it; null once that session or agent is deleted
  createdBySessionId: v.nullable(v.string()),
  createdByAgentId: v.nullable(v.number()),
  latestVersion: v.number(),
  // the frames present at latestVersion, and their distinct kinds (for a list icon), sorted
  frameCount: v.number(),
  kinds: v.array(FrameKindSchema),
  sharing: v.picklist(artifactSharings),
  sharedWith: v.number(),
  // an archived artifact is hidden from the list and still readable by id; migration 123 archives
  // the artifacts that sat on a board
  archivedAt: v.nullable(v.date()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export type ArtifactView = v.InferOutput<typeof ArtifactSchema>;

const PointSchema = v.object({
  x: v.pipe(v.number(), v.finite()),
  y: v.pipe(v.number(), v.finite()),
});

export const MarkShapeSchema = v.object({
  type: v.picklist(markShapeTypes),
  points: v.pipe(v.array(PointSchema), v.minLength(1), v.maxLength(MARK_POINTS_MAX)),
  anchor: v.optional(PointSchema),
});

const markSources = ['owner', 'external'] as const;
export type MarkSource = (typeof markSources)[number];

export type MarkShape = v.InferOutput<typeof MarkShapeSchema>;

// What a mark's snippet is cut to rather than refused: the client sends the element's text as it is.
const trimmedSnippet = v.pipe(
  v.string(),
  v.transform((text) => text.trim().slice(0, MARK_SNIPPET_MAX)),
);

export const ArtifactMarkInputSchema = v.object({
  // the version the mark was drawn on
  version: IdSchema,
  // the frame it was drawn on; it must exist at `version`
  frameId: v.pipe(v.string(), v.uuid()),
  shape: MarkShapeSchema,
  comment: v.optional(v.pipe(v.string(), v.maxLength(MARK_COMMENT_MAX)), ''),
  elementSelector: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(MARK_SELECTOR_MAX)))),
  elementSnippet: v.optional(v.nullable(trimmedSnippet)),
});

export type ArtifactMarkInput = v.InferOutput<typeof ArtifactMarkInputSchema>;

const markChanges = ['new', 'changed', 'deleted'] as const;
export type MarkChange = (typeof markChanges)[number];

export const MarkEditBodySchema = v.pipe(
  v.strictObject({
    comment: v.optional(v.pipe(v.string(), v.maxLength(MARK_COMMENT_MAX))),
    shape: v.optional(MarkShapeSchema),
  }),
  v.check(
    (input) => input.comment !== undefined || input.shape !== undefined,
    'Give a comment, a shape or both',
  ),
);

export const ArtifactMarkSchema = v.object({
  id: v.number(),
  artifactId: v.string(),
  // the frame the mark was drawn on, pinned like `version`
  frameId: v.pipe(v.string(), v.uuid()),
  // counts the artifact's marks from 1 and is never reused; the "Mark 3" an agent reads
  number: v.number(),
  version: v.number(),
  shape: MarkShapeSchema,
  comment: v.string(),
  elementSelector: v.nullable(v.string()),
  elementSnippet: v.nullable(v.string()),
  createdAt: v.date(),
  // null until the owner's next message to a session took the mark
  sentAt: v.nullable(v.date()),
  sentSessionId: v.nullable(v.string()),
  source: v.picklist(markSources),
  authorEmail: v.nullable(v.string()),
  authorName: v.nullable(v.string()),
  browserCode: v.nullable(v.string()),
  change: v.nullable(v.picklist(markChanges)),
  sent: v.nullable(v.object({ comment: v.string(), shape: MarkShapeSchema })),
  editedAt: v.nullable(v.date()),
  editedByOwner: v.boolean(),
  deletedAt: v.nullable(v.date()),
  deletedBy: v.nullable(v.string()),
  deletionSentAt: v.nullable(v.date()),
});

export type ArtifactMarkView = v.InferOutput<typeof ArtifactMarkSchema>;

export const ArtifactVersionEntrySchema = v.object({
  version: v.number(),
  createdAt: v.date(),
  sessionId: v.nullable(v.string()),
  agentId: v.nullable(v.number()),
});

export type ArtifactVersionEntry = v.InferOutput<typeof ArtifactVersionEntrySchema>;

export const ArtifactProofSchema = v.object({
  sessionId: v.nullable(v.string()),
  recordedAt: v.date(),
  prNumber: v.nullable(v.number()),
  prHeadSha: v.nullable(v.string()),
  prClosedAt: v.nullable(v.date()),
});

export type ArtifactProofView = v.InferOutput<typeof ArtifactProofSchema>;

const ArtifactChatSchema = v.object({
  sessionId: v.nullable(v.string()),
  ended: v.boolean(),
});

export type ArtifactChatView = v.InferOutput<typeof ArtifactChatSchema>;

export const ArtifactDetailSchema = v.object({
  ...ArtifactSchema.entries,
  chat: ArtifactChatSchema,
  // the version `frames` are as of
  version: v.number(),
  // the frames present at `version`, in tab order
  frames: v.array(ArtifactFrameSchema),
  versions: v.array(ArtifactVersionEntrySchema),
  marks: v.array(ArtifactMarkSchema),
  proof: v.nullable(ArtifactProofSchema),
});

export type ArtifactDetailView = v.InferOutput<typeof ArtifactDetailSchema>;

const QueryNumberSchema = v.pipe(
  v.string(),
  v.regex(POSITIVE_INTEGER_PATTERN, 'Must be a positive whole number'),
  v.transform(Number),
  v.safeInteger('Must be a positive whole number'),
);

export const ArtifactListQuerySchema = v.strictObject({
  projectId: v.optional(
    v.union([
      v.pipe(
        v.literal('none'),
        v.transform((): null => null),
      ),
      QueryNumberSchema,
    ]),
  ),
});

export const ArtifactReadQuerySchema = v.strictObject({
  version: v.optional(QueryNumberSchema),
});
