import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import { createArtifact, getArtifact, updateArtifact } from '../artifacts/artifacts';
import type { ArtifactActor, ArtifactWritten as ModuleWritten } from '../artifacts/artifacts';
import type { ArtifactError, ArtifactResult } from '../artifacts/errors';
import { artifactIdOf, artifactLink, formatMarks } from '../artifacts/format';
import { frameNamesOf } from '../artifacts/frames';
import { HubToolError } from '../claude/tools/contract';
import type { ArtifactOps, ArtifactWritten } from '../claude/tools/artifactOps';
import type { HubCaller } from '../claude/tools/contract';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operations behind artifact_create, artifact_update and artifact_read
 * (claude/tools/artifacts.ts), bound to the calling session, its user and its agent: the grant is
 * checked again on every call (hubGrant.ts), and the module (artifacts/) is always called with the
 * caller's own user, so an artifact of another user is "No such artifact". A refusal of the module
 * is shown to the agent as a HubToolError, with the field issues in its message; a database failure
 * is thrown as what it was, which the tool reports as a fixed text and logs.
 */

type Caller = HubCaller & { agentId: number };

const refusalText = (error: ArtifactError): string =>
  error.issues.length === 0
    ? error.message
    : `${error.message}: ${error.issues.map((issue) => `${issue.path} ${issue.message}`).join('; ')}`;

// The value of a result, or the refusal the agent reads.
const valueOf = <T>(result: ArtifactResult<T>): T => {
  if (result.ok) return result.value;
  const { error } = result;
  if (error.kind === 'failed') throw error.cause ?? error;
  throw new HubToolError(refusalText(error));
};

const actorOf = ({ userId, sessionId, agentId }: Caller): ArtifactActor => ({
  userId,
  sessionId,
  agentId,
});

const idOf = (reference: string): string => {
  const id = artifactIdOf(reference);
  if (id === null) {
    throw new HubToolError(
      `${JSON.stringify(reference)} is not an artifact id or link. Give the id (a uuid) or a link ending /artifacts/<id>.`,
    );
  }
  return id;
};

const writtenOf = (written: ModuleWritten): ArtifactWritten => ({
  id: written.artifact.id,
  version: written.version,
  link: artifactLink(written.artifact.id),
  frames: written.frames,
});

export const artifactOps = (caller: Caller): ArtifactOps => ({
  artifactCreate: async ({ title, projectId, frames }) => {
    await stillGranted(caller, 'mcp__hub__artifact_create');
    // left out: the project the session is in now (change_project may have moved it)
    const filedUnder =
      projectId === undefined
        ? (await ownedSession(caller.userId, caller.sessionId)).projectId
        : projectId;
    return writtenOf(
      valueOf(await createArtifact(actorOf(caller), { title, projectId: filedUnder, frames })),
    );
  },

  artifactUpdate: async ({ artifact, ...changes }) => {
    await stillGranted(caller, 'mcp__hub__artifact_update');
    return writtenOf(valueOf(await updateArtifact(actorOf(caller), idOf(artifact), changes)));
  },

  artifactRead: async ({ artifact, version, unsentMarksOnly }) => {
    await stillGranted(caller, 'mcp__hub__artifact_read');
    const id = idOf(artifact);
    const detail = valueOf(
      await getArtifact(
        caller.userId,
        id,
        version === undefined ? {} : { version: String(version) },
        { unsentMarksOnly: unsentMarksOnly === true },
      ),
    );
    const [project, creator, frameNames] = await Promise.all([
      detail.projectId === null ? null : Project.findByPk(detail.projectId),
      detail.createdByAgentId === null
        ? null
        : Agent.findOne({ where: { id: detail.createdByAgentId, userId: caller.userId } }),
      frameNamesOf(detail.id),
    ]);
    return {
      id: detail.id,
      title: detail.title,
      projectName: project?.name ?? null,
      creatorName: creator?.name ?? null,
      latestVersion: detail.latestVersion,
      version: detail.version,
      link: artifactLink(detail.id),
      frames: detail.frames.map((frame) => ({
        id: frame.id,
        label: frame.label,
        kind: frame.kind,
        width: frame.width,
        content: frame.content,
      })),
      marksText: formatMarks(detail, detail.marks, frameNames),
      markCount: detail.marks.length,
    };
  },
});
