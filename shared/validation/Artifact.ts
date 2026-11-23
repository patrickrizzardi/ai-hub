import * as v from 'valibot';
import { IdSchema } from './IdList';

/*
 * Artifacts (migrations 121 and 123; server/modules/artifacts/): one artifact is one canvas of
 * labelled frames an agent made, each frame an HTML or markdown page. The artifact keeps every
 * version it has had and the marks the owner drew on its frames. A frame's content lives in
 * revisions: one per version in which that frame changed. Frame F at version N is F's newest
 * revision with version <= N; it is absent at N when it has none or that revision is a removal.
 * An artifact with one frame is a canvas with one frame. A frame's layout (x, y, width) is
 * current-only: moving a frame or changing its width never makes a version. A frame has no
 * height: the client measures the page and draws it full height. Every agent of the user may read
 * and update any of the user's artifacts (the always-on hub tools artifact_create, artifact_update
 * and artifact_read, Claude.ts alwaysOnHubTools); the owner sees them all. An artifact of another
 * user answers 404 like a missing one. The link is `/artifacts/<id>`.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /artifacts?projectId=<id>|none   ArtifactView[] (no content), unarchived only, newest
 *                                           edit first; with no projectId, every project and none
 *   GET    /artifacts/:id?version=N         ArtifactDetailView: the row, `version` (the latest when
 *                                           left out), `versions`, `frames` as of that version
 *                                           (content included, layout current) and every mark of
 *                                           every version, oldest first. An archived artifact is
 *                                           readable here.
 *   PATCH  /artifacts/:id/frames/:frameId   ArtifactDetailView (the latest version); the owner's
 *                                           drag (x, y) and resize (width); ArtifactFramePatchSchema;
 *                                           makes no version; a frame of another artifact is 404
 *   POST   /artifacts/:id/marks             201 ArtifactMarkView; ArtifactMarkInputSchema; the frame
 *                                           must exist at the mark's version, else 404
 *   DELETE /artifacts/:id/marks/:markId     200 ArtifactMarkView, the deleted mark; a mark already
 *                                           sent to an agent answers 409
 * Socket: rowUpdated kind `artifact` (ArtifactView, with its latestVersion) when an agent creates
 * or updates an artifact and when a frame is patched; an open viewer reloads over GET. The owner's
 * chat message that carries `artifactId` (Socket.ts) takes the artifact's unsent marks, listed
 * grouped by frame label.
 *
 * Coordinates of a mark are in pixels of its frame's own document (the iframe's page, not the hub
 * window), so a mark lands on the same spot whatever the viewer's size. A mark stays pinned to
 * `version`, the version it was drawn on, and to `frameId`.
 */

export const artifactKinds = ['html', 'markdown'] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

export const markShapeTypes = ['circle', 'arrow', 'freehand', 'pin'] as const;
export type MarkShapeType = (typeof markShapeTypes)[number];

// The content of one frame in one version, in bytes of UTF-8 (the database checks the same bound).
export const ARTIFACT_CONTENT_MAX_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_TITLE_MAX = 200;
export const FRAME_LABEL_MAX = 200;
// A frame's width in canvas px (px at zoom 1); it has no height, the client measures the page.
export const FRAME_WIDTH_MIN = 320;
export const FRAME_WIDTH_MAX = 10_000;
export const FRAME_WIDTH_DEFAULT = 1280;
// the space between a frame and the one placed after it
export const FRAME_GAP = 80;
// the most frames one artifact_create call makes, or one artifact_update call adds, updates,
// removes or moves, each
export const ARTIFACT_FRAME_CALL_MAX = 50;
export const MARK_POINTS_MAX = 5000;
export const MARK_COMMENT_MAX = 5000;
export const MARK_SELECTOR_MAX = 1000;
export const MARK_SNIPPET_MAX = 200;

export const ArtifactKindSchema = v.picklist(artifactKinds);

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

export const ArtifactFrameLabelSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'A label is required'),
  v.maxLength(FRAME_LABEL_MAX, `A label can be at most ${FRAME_LABEL_MAX} characters`),
);

const CoordinateSchema = v.pipe(v.number(), v.finite('Must be a finite number'));

export const ArtifactFrameWidthSchema = v.pipe(
  v.number(),
  v.finite('Must be a finite number'),
  v.minValue(FRAME_WIDTH_MIN, `Must be at least ${FRAME_WIDTH_MIN}`),
  v.maxValue(FRAME_WIDTH_MAX, `Must be at most ${FRAME_WIDTH_MAX}`),
);

// A frame's current layout, in canvas units: x and y are its top-left corner, any finite number,
// negative included.
export const ArtifactFrameLayoutSchema = v.object({
  x: CoordinateSchema,
  y: CoordinateSchema,
  width: ArtifactFrameWidthSchema,
});

export type ArtifactFrameLayout = v.InferOutput<typeof ArtifactFrameLayoutSchema>;

// A frame as of one version of its artifact: that version's label, kind and content, and the
// current layout.
export const ArtifactFrameSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  label: v.string(),
  kind: ArtifactKindSchema,
  content: v.string(),
  ...ArtifactFrameLayoutSchema.entries,
  // the frame's order on the canvas, from 0
  position: v.number(),
});

export type ArtifactFrameView = v.InferOutput<typeof ArtifactFrameSchema>;

// A layout that names only what it changes; the rest keeps its value, or is placed on add.
export const ArtifactPartialLayoutSchema = v.strictObject({
  x: v.optional(CoordinateSchema),
  y: v.optional(CoordinateSchema),
  width: v.optional(ArtifactFrameWidthSchema),
});

export type ArtifactPartialLayout = v.InferOutput<typeof ArtifactPartialLayoutSchema>;

// The owner's drag or resize (PATCH /artifacts/:id/frames/:frameId): at least one field.
export const ArtifactFramePatchSchema = v.pipe(
  ArtifactPartialLayoutSchema,
  v.check(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    'Give at least one of x, y, width',
  ),
);

export type ArtifactFramePatch = v.InferOutput<typeof ArtifactFramePatchSchema>;

/*
 * Where a new frame goes: right of the rightmost frame with FRAME_GAP between, level with it, at
 * the default width; (0, 0) on an empty canvas. Fields the caller gives win over the automatic
 * ones, each on its own, so `{ width: 400 }` is auto-placed and 400 wide. O(n) time over the
 * frames, O(1) memory.
 */
export const placeNewFrame = (
  frames: ReadonlyArray<ArtifactFrameLayout>,
  wanted: ArtifactPartialLayout = {},
): ArtifactFrameLayout => {
  const rightmost = frames.reduce<ArtifactFrameLayout | undefined>(
    (furthest, frame) =>
      furthest === undefined || frame.x + frame.width > furthest.x + furthest.width
        ? frame
        : furthest,
    undefined,
  );
  return {
    x: wanted.x ?? (rightmost === undefined ? 0 : rightmost.x + rightmost.width + FRAME_GAP),
    y: wanted.y ?? rightmost?.y ?? 0,
    width: wanted.width ?? FRAME_WIDTH_DEFAULT,
  };
};

// A frame's layout with a patch's fields over it.
export const patchFrameLayout = (
  current: ArtifactFrameLayout,
  patch: ArtifactPartialLayout,
): ArtifactFrameLayout => ({
  x: patch.x ?? current.x,
  y: patch.y ?? current.y,
  width: patch.width ?? current.width,
});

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
  kinds: v.array(ArtifactKindSchema),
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
});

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
});

export type ArtifactMarkView = v.InferOutput<typeof ArtifactMarkSchema>;

export const ArtifactVersionEntrySchema = v.object({
  version: v.number(),
  createdAt: v.date(),
  sessionId: v.nullable(v.string()),
  agentId: v.nullable(v.number()),
});

export type ArtifactVersionEntry = v.InferOutput<typeof ArtifactVersionEntrySchema>;

export const ArtifactDetailSchema = v.object({
  ...ArtifactSchema.entries,
  // the version `frames` are as of
  version: v.number(),
  // the frames present at `version`, in canvas order
  frames: v.array(ArtifactFrameSchema),
  versions: v.array(ArtifactVersionEntrySchema),
  marks: v.array(ArtifactMarkSchema),
});

export type ArtifactDetailView = v.InferOutput<typeof ArtifactDetailSchema>;

const QueryNumberSchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d*$/, 'Must be a positive whole number'),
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
