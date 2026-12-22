import { createHash } from 'node:crypto';

import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import type ArtifactMark from '../../database/models/ArtifactMark';
import { markChange } from './markChange';

const BROWSER_CODE_LENGTH = 4;

export const browserCodeOf = (guestId: string | null): string | null =>
  guestId === null
    ? null
    : createHash('sha256').update(guestId).digest('hex').slice(0, BROWSER_CODE_LENGTH);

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
  authorName: row.authorName,
  browserCode: browserCodeOf(row.guestId),
  change: markChange(row),
  sent:
    row.sentComment === null || row.sentShape === null
      ? null
      : { comment: row.sentComment, shape: row.sentShape },
  editedAt: row.editedAt,
  editedByOwner: row.editedByOwner,
  deletedAt: row.deletedAt,
  deletedBy: row.deletedBy,
  deletionSentAt: row.deletionSentAt,
});
