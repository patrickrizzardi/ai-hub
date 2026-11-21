import * as v from 'valibot';
import { ArtifactListQuerySchema, ArtifactSchema, ArtifactTitleSchema } from './Artifact';

/*
 * Artifact boards (migration 122; server/modules/artifacts/boards.ts): a canvas that groups
 * artifacts (Artifact.ts) as frames. A board does not replace its artifacts: each frame stays its
 * own artifact with its own versions, marks and link, and the board is the list of where each one
 * sits. An artifact sits on a board at most once and may sit on several boards. Deleting an
 * artifact removes its frames; the board stays. Every agent of the user reads and edits any board
 * of the user (the always-on hub tools artifact_board_create, artifact_board_frames,
 * artifact_board_read, Claude.ts alwaysOnHubTools); the owner sees them all. A board of another
 * user answers 404 like a missing one. The board's link is `/artifacts/boards/<id>`.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET   /artifact-boards?projectId=<id>|none          ArtifactBoardListItem[] (no frames, with
 *                                                       frameCount), newest edit first; with no
 *                                                       projectId, every project and none
 *   GET   /artifact-boards/:id                          ArtifactBoardView: the board and its
 *                                                       frames (each its ArtifactView, with no
 *                                                       content, and its placement), oldest
 *                                                       frame first
 *   PATCH /artifact-boards/:id/frames/:artifactId       ArtifactBoardView; FramePatchSchema, the
 *                                                       owner's drag (x, y) and resize (width,
 *                                                       height); a frame that is not on the board
 *                                                       is 404
 * Content and marks stay on the /artifacts/:id routes (Artifact.ts).
 * Socket: rowUpdated kind `artifactBoard` (ArtifactBoardView, the full board) on any change to the
 * board or its frames, from a tool or from the PATCH; an artifact's new version is still the
 * `artifact` message (Artifact.ts), which the client swaps into the frames that show it. The
 * owner's chat message that carries `boardId` (Socket.ts) takes the unsent marks of every frame.
 *
 * Placement is in canvas units (px at zoom 1): x and y are the frame's top-left corner and may be
 * any finite number, negative included; width and height are each FRAME_MIN to FRAME_MAX.
 */

export const BOARD_FRAME_MIN = 200;
export const BOARD_FRAME_MAX = 10_000;
export const BOARD_FRAME_DEFAULT_WIDTH = 1280;
export const BOARD_FRAME_DEFAULT_HEIGHT = 800;
// the space between a frame and the one an agent places after it
export const BOARD_FRAME_GAP = 80;
// the most frames one artifact_board_frames call adds, moves or removes, each
export const BOARD_FRAME_CALL_MAX = 50;

export const ArtifactBoardTitleSchema = ArtifactTitleSchema;

const CoordinateSchema = v.pipe(v.number(), v.finite('Must be a finite number'));

const SizeSchema = v.pipe(
  v.number(),
  v.finite('Must be a finite number'),
  v.minValue(BOARD_FRAME_MIN, `Must be at least ${BOARD_FRAME_MIN}`),
  v.maxValue(BOARD_FRAME_MAX, `Must be at most ${BOARD_FRAME_MAX}`),
);

export const FramePlacementSchema = v.object({
  x: CoordinateSchema,
  y: CoordinateSchema,
  width: SizeSchema,
  height: SizeSchema,
});

export type FramePlacement = v.InferOutput<typeof FramePlacementSchema>;

// A placement that names only what it changes; the rest keeps its value, or is auto-placed on add.
export const PartialPlacementSchema = v.strictObject({
  x: v.optional(CoordinateSchema),
  y: v.optional(CoordinateSchema),
  width: v.optional(SizeSchema),
  height: v.optional(SizeSchema),
});

export type PartialPlacement = v.InferOutput<typeof PartialPlacementSchema>;

// The owner's drag or resize: at least one field.
export const FramePatchSchema = v.pipe(
  PartialPlacementSchema,
  v.check(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    'Give at least one of x, y, width, height',
  ),
);

export const ArtifactBoardFrameSchema = v.object({
  // the artifact on the frame, as the artifact list shows it (no content)
  artifact: ArtifactSchema,
  ...FramePlacementSchema.entries,
  createdAt: v.date(),
});

export type ArtifactBoardFrameView = v.InferOutput<typeof ArtifactBoardFrameSchema>;

export const ArtifactBoardSummarySchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  userId: v.number(),
  // null for a board with no project
  projectId: v.nullable(v.number()),
  title: v.string(),
  // who made it; null once that session or agent is deleted
  createdBySessionId: v.nullable(v.string()),
  createdByAgentId: v.nullable(v.number()),
  createdAt: v.date(),
  updatedAt: v.date(),
});

export const ArtifactBoardSchema = v.object({
  ...ArtifactBoardSummarySchema.entries,
  frames: v.array(ArtifactBoardFrameSchema),
});

export type ArtifactBoardView = v.InferOutput<typeof ArtifactBoardSchema>;

export const ArtifactBoardListItemSchema = v.object({
  ...ArtifactBoardSummarySchema.entries,
  frameCount: v.number(),
});

export type ArtifactBoardListItem = v.InferOutput<typeof ArtifactBoardListItemSchema>;

// ?projectId=<id>|none, as for the artifact list
export const ArtifactBoardListQuerySchema = ArtifactListQuerySchema;

export const artifactBoardLink = (boardId: string): string => `/artifacts/boards/${boardId}`;

/*
 * Where a new frame goes: right of the rightmost frame with BOARD_FRAME_GAP between, level with it,
 * at the default size; (0, 0) on an empty board. Fields the caller gives win over the automatic
 * ones, each on its own, so `{ width: 400 }` is auto-placed and 400 wide. O(n) time over the
 * frames, O(1) memory.
 */
export const placeNewFrame = (
  frames: ReadonlyArray<FramePlacement>,
  wanted: PartialPlacement = {},
): FramePlacement => {
  const rightmost = frames.reduce<FramePlacement | undefined>(
    (furthest, frame) =>
      furthest === undefined || frame.x + frame.width > furthest.x + furthest.width
        ? frame
        : furthest,
    undefined,
  );
  return {
    x: wanted.x ?? (rightmost === undefined ? 0 : rightmost.x + rightmost.width + BOARD_FRAME_GAP),
    y: wanted.y ?? rightmost?.y ?? 0,
    width: wanted.width ?? BOARD_FRAME_DEFAULT_WIDTH,
    height: wanted.height ?? BOARD_FRAME_DEFAULT_HEIGHT,
  };
};

// A frame's placement with a patch's fields over it.
export const patchPlacement = (
  current: FramePlacement,
  patch: PartialPlacement,
): FramePlacement => ({
  x: patch.x ?? current.x,
  y: patch.y ?? current.y,
  width: patch.width ?? current.width,
  height: patch.height ?? current.height,
});
