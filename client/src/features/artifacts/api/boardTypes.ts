import type {
  ArtifactBoardFrameView,
  ArtifactBoardListItem,
  ArtifactBoardView,
  PartialPlacement,
} from '@shared/validation/ArtifactBoard';

import type { Wire } from '../../library/api/types';

/** A board with its frames (each its artifact, with no content, and its placement). */
export type ArtifactBoard = Wire<ArtifactBoardView>;
export type BoardFrame = Wire<ArtifactBoardFrameView>;
/** A board's row on the Boards list, with its frame count. */
export type BoardRow = Wire<ArtifactBoardListItem>;
export type { PartialPlacement };
