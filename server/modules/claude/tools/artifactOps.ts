import type { ArtifactKind, FrameKind } from '../../../../shared/validation/Artifact';

/*
 * The ops behind the artifact tools (artifacts.ts; sessions/hubArtifacts.ts), part of HubOps
 * (contract.ts), each bound to the calling session: create files an artifact under the caller's
 * session's project unless told another, update saves the next version of any artifact of the
 * caller's user (or only renames it), read answers the artifact's frames with their
 * marks. A refusal is a HubToolError the agent reads.
 */

// A repo-linked frame's file: a ref left out or null follows the project's default branch.
export interface RepoLinkRequest {
  projectId: number;
  path: string;
  ref?: string | null | undefined;
}

// A frame to make: html and markdown frames give content, a repo frame gives repo.
export interface NewFrameRequest {
  label: string;
  kind: ArtifactKind;
  content?: string | undefined;
  repo?: RepoLinkRequest | undefined;
}

// `projectId` on a create is undefined for "the caller's session's project", null for no project, or a project id.
export interface ArtifactCreateRequest {
  title: string;
  projectId?: number | null | undefined;
  frames: ReadonlyArray<NewFrameRequest>;
}

export interface ArtifactUpdateRequest {
  artifact: string;
  title?: string | undefined;
  add?: ReadonlyArray<NewFrameRequest> | undefined;
  // `frame` is a frame's id
  update?:
    | ReadonlyArray<{
        frame: string;
        label?: string | undefined;
        content?: string | undefined;
        repo?:
          | {
              projectId?: number | undefined;
              path?: string | undefined;
              ref?: string | null | undefined;
            }
          | undefined;
        edits?:
          | ReadonlyArray<{ oldText: string; newText: string; replaceAll?: boolean | undefined }>
          | undefined;
      }>
    | undefined;
  remove?: ReadonlyArray<string> | undefined;
}

export interface ArtifactReadRequest {
  artifact: string;
  version?: number | undefined;
  unsentMarksOnly?: boolean | undefined;
}

// The artifact written, its version and link, and the frames present at that version.
export interface ArtifactWritten {
  id: string;
  version: number;
  link: string;
  frames: Array<{ id: string; label: string }>;
  // the artifact's active shares outside the hub, which the owner made (empty when there are none)
  shares: Array<ArtifactShareNote>;
}

export interface ArtifactShareNote {
  access: 'public' | 'email';
  url: string;
  // the version it stays frozen at; null: it follows every save
  pinnedVersion: number | null;
  // why the save did not reach it; null when it did (or when it is pinned)
  publishError: string | null;
}

export interface ArtifactReadAnswer {
  id: string;
  title: string;
  // the project's name; null for an artifact with no project
  projectName: string | null;
  // the agent that made it; null once that agent is deleted
  creatorName: string | null;
  latestVersion: number;
  // the version `frames` are as of
  version: number;
  link: string;
  frames: Array<{
    id: string;
    label: string;
    kind: FrameKind;
    // the page width the side-by-side view draws the frame at
    width: number;
    content: string;
  }>;
  // the marks grouped by frame as the structured text (artifacts/format.ts); '' when there are none
  // to show
  marksText: string;
  markCount: number;
  // the hub-recorded screenshots shown as images, in tab order (artifacts/proof/view.ts)
  images: Array<{ frameId: string; label: string; mimeType: string; data: string }>;
  // screenshots left out of `images`, each with the reason; a reader reports them as unchecked
  notShown: Array<{ frameId: string; label: string; reason: string }>;
  // the routes the recording drive visited, in order; null when no drive recorded this artifact
  driveLog: {
    routes: Array<{ route: string; at: string }>;
    prNumber: number | null;
    prHeadSha: string | null;
  } | null;
}

export interface ArtifactOps {
  artifactCreate: (request: ArtifactCreateRequest) => Promise<ArtifactWritten>;
  artifactUpdate: (request: ArtifactUpdateRequest) => Promise<ArtifactWritten>;
  artifactRead: (request: ArtifactReadRequest) => Promise<ArtifactReadAnswer>;
}
