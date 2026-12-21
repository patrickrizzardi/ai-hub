import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import type ArtifactMark from '../../database/models/ArtifactMark';

export const viewOfMark = (row: ArtifactMark): ArtifactMarkView => ({
  id: row.id,
  artifactId: row.artifactId,
  frameId: row.frameId,
  number: row.number,
  version: row.version,
  shape: row.shape,
  comment: row.comment,
  elementSelector: row.elementSelector,
  elementSnippet: row.elementSnippet,
  createdAt: row.createdAt,
  sentAt: row.sentAt,
  sentSessionId: row.sentSessionId,
  source: row.source,
  authorEmail: row.authorEmail,
});
