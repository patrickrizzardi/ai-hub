import type {
  ArtifactDetailView,
  ArtifactFrameView,
  ArtifactMarkInput,
  ArtifactMarkView,
  ArtifactProofView,
  ArtifactView,
  MarkShape,
} from '@shared/validation/Artifact';

import type { Wire } from '../../library/api/types';

/** An artifact's list row as it arrives over HTTP or the socket: every date an ISO string. */
export type ArtifactRow = Wire<ArtifactView>;
/** One artifact with its frames as of one version, its versions and every mark. */
export type ArtifactDetail = Wire<ArtifactDetailView>;
/** One frame of an artifact, shown as a version: label, kind, content and its page width. */
export type ArtifactFrame = Wire<ArtifactFrameView>;
export type ArtifactMark = Wire<ArtifactMarkView>;
export type { ArtifactMarkInput, MarkShape };

export type ArtifactProof = Wire<ArtifactProofView>;
