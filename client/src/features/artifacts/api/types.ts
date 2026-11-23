import type {
  ArtifactDetailView,
  ArtifactFramePatch,
  ArtifactFrameView,
  ArtifactMarkInput,
  ArtifactMarkView,
  ArtifactView,
  MarkShape,
} from '@shared/validation/Artifact';

import type { Wire } from '../../library/api/types';

/** An artifact's list row as it arrives over HTTP or the socket: every date an ISO string. */
export type ArtifactRow = Wire<ArtifactView>;
/** One artifact with its frames as of one version, its versions and every mark. */
export type ArtifactDetail = Wire<ArtifactDetailView>;
/** One frame of an artifact: label, kind, content and layout (it has no height). */
export type ArtifactFrame = Wire<ArtifactFrameView>;
export type ArtifactMark = Wire<ArtifactMarkView>;
export type { ArtifactFramePatch, ArtifactMarkInput, MarkShape };
