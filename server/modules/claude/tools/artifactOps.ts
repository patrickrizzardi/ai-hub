import type { ArtifactKind } from '../../../../shared/validation/Artifact';

/*
 * The ops behind the artifact tools (artifacts.ts; sessions/hubArtifacts.ts), part of HubOps
 * (contract.ts), each bound to the calling session: create files an artifact under the caller's
 * session's project unless told another, update saves the next version of any artifact of the
 * caller's user, read answers the artifact's text with its marks. A refusal is a HubToolError the
 * agent reads.
 */

// `projectId` on a create is undefined for "the caller's session's project", null for no project, or a project id.
export interface ArtifactCreateRequest {
  title: string;
  kind: ArtifactKind;
  content: string;
  projectId?: number | null | undefined;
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

// The artifact written, its new latest version and its link.
export interface ArtifactWritten {
  id: string;
  version: number;
  link: string;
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
}
