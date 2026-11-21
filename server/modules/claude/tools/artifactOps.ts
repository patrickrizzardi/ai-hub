import type { ArtifactKind } from '../../../../shared/validation/Artifact';
import type { FramePlacement, PartialPlacement } from '../../../../shared/validation/ArtifactBoard';

/*
 * The ops behind the artifact and artifact board tools (artifacts.ts; sessions/hubArtifacts.ts), part of HubOps
 * (contract.ts), each bound to the calling session: create files an artifact under the caller's
 * session's project unless told another, update saves the next version of any artifact of the
 * caller's user, read answers the artifact's text with its marks. A refusal is a HubToolError the
 * agent reads.
 */

// `projectId` on a create is undefined for "the caller's session's project", null for no project, or a project id.
export interface ArtifactCreateRequest {
  // x, y, width and height place the artifact on `board`; they are refused without it
  title: string;
  kind: ArtifactKind;
  content: string;
  projectId?: number | null | undefined;
  // a board (id or link) to place the new artifact on in the same call; the placement fields left
  // out are auto-placed (shared/validation/ArtifactBoard.ts placeNewFrame)
  board?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
}

export interface ArtifactUpdateRequest {
  artifact: string;
  content: string;
  title?: string | undefined;
}

export interface ArtifactReadRequest {
  artifact: string;
  version?: number | undefined;
  unsentMarksOnly?: boolean | undefined;
}

// The artifact written, its new latest version and its link; `placedOn` when it went onto a board.
export interface ArtifactWritten {
  id: string;
  version: number;
  link: string;
  placedOn?: { boardId: string; boardLink: string; placement: FramePlacement };
}

export interface BoardCreateRequest {
  title: string;
  // as ArtifactCreateRequest.projectId
  projectId?: number | null | undefined;
}

export interface BoardFramesRequest {
  board: string;
  // each entry names an artifact by id or link
  add?: ReadonlyArray<{ artifact: string } & PartialPlacement> | undefined;
  move?: ReadonlyArray<{ artifact: string } & PartialPlacement> | undefined;
  remove?: ReadonlyArray<string> | undefined;
}

export interface BoardReadRequest {
  board: string;
}

export interface BoardFrameAnswer {
  artifactId: string;
  title: string;
  kind: ArtifactKind;
  latestVersion: number;
  link: string;
  placement: FramePlacement;
  // the frame's unsent marks as the structured text (artifacts/format.ts); '' when there are none
  marksText: string;
  markCount: number;
}

export interface BoardAnswer {
  id: string;
  title: string;
  link: string;
  projectName: string | null;
  frames: Array<BoardFrameAnswer>;
}

export interface ArtifactReadAnswer {
  id: string;
  title: string;
  kind: ArtifactKind;
  // the project's name; null for an artifact with no project
  projectName: string | null;
  // the agent that made it; null once that agent is deleted
  creatorName: string | null;
  latestVersion: number;
  // the version `content` is
  version: number;
  content: string;
  link: string;
  // the marks as the structured text (artifacts/format.ts); '' when there are none to show
  marksText: string;
  markCount: number;
}

export interface ArtifactOps {
  artifactCreate: (request: ArtifactCreateRequest) => Promise<ArtifactWritten>;
  artifactUpdate: (request: ArtifactUpdateRequest) => Promise<ArtifactWritten>;
  artifactRead: (request: ArtifactReadRequest) => Promise<ArtifactReadAnswer>;
  artifactBoardCreate: (request: BoardCreateRequest) => Promise<{ id: string; link: string }>;
  // answers the board as it is after the changes; a refusal anywhere changes nothing
  artifactBoardFrames: (request: BoardFramesRequest) => Promise<BoardAnswer>;
  artifactBoardRead: (request: BoardReadRequest) => Promise<BoardAnswer>;
}
