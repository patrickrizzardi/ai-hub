import type { ArtifactMark, ArtifactRow } from './api/types';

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

export const markRow = (number: number, over: Partial<ArtifactMark> = {}): ArtifactMark => ({
  id: number,
  artifactId: '0b0f1d6e-1111-4a11-8a11-000000000001',
  frameId: '0b0f1d6e-2222-4a22-8a22-00000000000a',
  number,
  version: 1,
  shape: { type: 'pin', points: [{ x: 5, y: 6 }] },
  comment: `Mark ${number}`,
  elementSelector: null,
  elementSnippet: null,
  createdAt: '2026-11-24T01:05:00.000Z',
  sentAt: null,
  sentSessionId: null,
  source: 'owner',
  authorEmail: null,
  authorName: null,
  browserCode: null,
  change: 'new',
  sent: null,
  editedAt: null,
  editedByOwner: false,
  deletedAt: null,
  deletedBy: null,
  deletionSentAt: null,
  ...over,
});
