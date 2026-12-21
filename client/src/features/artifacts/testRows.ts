import type { ArtifactRow } from './api/types';

/** A list row as GET /artifacts answers it: an HTML artifact of one frame, made by the planner. */
export const artifactRow = (
  id: string,
  title: string,
  over: Partial<ArtifactRow> = {},
): ArtifactRow => ({
  id,
  userId: 1,
  projectId: 1,
  title,
  createdBySessionId: null,
  createdByAgentId: 3,
  latestVersion: 1,
  frameCount: 1,
  kinds: ['html'],
  sharing: 'none',
  sharedWith: 0,
  archivedAt: null,
  createdAt: '2026-11-30T10:00:00.000Z',
  updatedAt: '2026-11-30T10:00:00.000Z',
  ...over,
});

/** The "row updated" frame the hub pushes when an agent creates or changes an artifact. */
export const artifactFrame = (
  row: ArtifactRow,
): { type: string; kind: string; row: ArtifactRow } => ({
  type: 'rowUpdated',
  kind: 'artifact',
  row,
});
