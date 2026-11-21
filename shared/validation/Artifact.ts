import * as v from 'valibot';
import { IdSchema } from './IdList';

/*
 * Artifacts (migration 121; server/modules/artifacts/): an HTML or markdown mockup an agent made,
 * kept in the database with every version it has had, and the marks the owner drew on it. Every
 * agent of the user may read and update any of the user's artifacts (the always-on hub tools
 * artifact_create, artifact_update and artifact_read, Claude.ts alwaysOnHubTools); the owner sees
 * them all. An artifact of another user answers 404 like a missing one.
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /artifacts?projectId=<id>|none   ArtifactView[] (no content), newest edit first; with no
 *                                           projectId, every project and none
 *   GET    /artifacts/:id?version=N         ArtifactDetailView: the row, that version's content
 *                                           (the latest when version is left out), the list of
 *                                           versions and every mark of every version, oldest first
 *   POST   /artifacts/:id/marks             201 ArtifactMarkView; ArtifactMarkInputSchema
 *   DELETE /artifacts/:id/marks/:markId     200 ArtifactMarkView, the deleted mark; a mark already
 *                                           sent to an agent answers 409
 * Socket: rowUpdated kind `artifact` (ArtifactView, with its latestVersion) when an agent creates
 * or updates an artifact; an open viewer reloads over GET. The owner's chat message that carries
 * `artifactId` (Socket.ts) takes the artifact's unsent marks.
 *
 * Coordinates of a mark are in pixels of the artifact's own document (the iframe's page, not the
 * hub window), so a mark lands on the same spot whatever the viewer's size. A mark stays pinned to
 * `version`, the version it was drawn on.
 */

export const artifactKinds = ['html', 'markdown'] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

export const markShapeTypes = ['circle', 'arrow', 'freehand', 'pin'] as const;
export type MarkShapeType = (typeof markShapeTypes)[number];

// The content of one version, in bytes of UTF-8 (the database checks the same bound).
export const ARTIFACT_CONTENT_MAX_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_TITLE_MAX = 200;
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

export const ArtifactSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  userId: v.number(),
  // null for an artifact with no project
  projectId: v.nullable(v.number()),
  title: v.string(),
  kind: ArtifactKindSchema,
  // who made it; null once that session or agent is deleted
  createdBySessionId: v.nullable(v.string()),
  createdByAgentId: v.nullable(v.number()),
  latestVersion: v.number(),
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
  shape: MarkShapeSchema,
  comment: v.optional(v.pipe(v.string(), v.maxLength(MARK_COMMENT_MAX)), ''),
  elementSelector: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(MARK_SELECTOR_MAX)))),
  elementSnippet: v.optional(v.nullable(trimmedSnippet)),
});

export type ArtifactMarkInput = v.InferOutput<typeof ArtifactMarkInputSchema>;

export const ArtifactMarkSchema = v.object({
  id: v.number(),
  artifactId: v.string(),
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
  // the version `content` is
  version: v.number(),
  content: v.string(),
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
