import type {
  ArtifactDetailView,
  ArtifactMarkInput,
  ArtifactMarkView,
  ArtifactView,
  MarkShape,
} from '@shared/validation/Artifact';

import type { Wire } from '../../library/api/types';

/** An artifact's list row as it arrives over HTTP or the socket: every date an ISO string. */
export type ArtifactRow = Wire<ArtifactView>;
/** One artifact with the content of one version, its versions and every mark. */
export type ArtifactDetail = Wire<ArtifactDetailView>;
export type ArtifactMark = Wire<ArtifactMarkView>;
export type { ArtifactMarkInput, MarkShape };
