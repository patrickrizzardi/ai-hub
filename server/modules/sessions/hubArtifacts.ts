import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { createArtifact, getArtifact, updateArtifact } from '../artifacts/artifacts';
import type { ArtifactActor } from '../artifacts/artifacts';
import type { ArtifactError, ArtifactResult } from '../artifacts/errors';
import { artifactIdOf, artifactLink, formatMarks } from '../artifacts/format';
import { HubToolError } from '../claude/tools/contract';
import type { ArtifactOps } from '../claude/tools/artifactOps';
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

export const artifactOps = (caller: Caller): ArtifactOps => ({
  artifactCreate: async ({ title, kind, content, projectId }) => {
    await stillGranted(caller, 'mcp__hub__artifact_create');
    // left out: the project the session is in now (change_project may have moved it)
    const filedUnder =
      projectId === undefined
        ? (await ownedSession(caller.userId, caller.sessionId)).projectId
        : projectId;
    const made = valueOf(
      await createArtifact(actorOf(caller), { title, kind, content, projectId: filedUnder }),
    );
    return { id: made.id, version: made.latestVersion, link: artifactLink(made.id) };
  },

  artifactUpdate: async ({ artifact, content, title }) => {
    await stillGranted(caller, 'mcp__hub__artifact_update');
    const id = idOf(artifact);
    const saved = valueOf(await updateArtifact(actorOf(caller), id, { content, title }));
    return { id: saved.id, version: saved.latestVersion, link: artifactLink(saved.id) };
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
    const [project, creator] = await Promise.all([
      detail.projectId === null ? null : Project.findByPk(detail.projectId),
      detail.createdByAgentId === null
        ? null
        : Agent.findOne({ where: { id: detail.createdByAgentId, userId: caller.userId } }),
    ]);
    const marks: ReadonlyArray<ArtifactMarkView> = detail.marks;
    return {
      id: detail.id,
      title: detail.title,
      kind: detail.kind,
      projectName: project?.name ?? null,
      creatorName: creator?.name ?? null,
      latestVersion: detail.latestVersion,
      version: detail.version,
      content: detail.content,
      link: artifactLink(detail.id),
      marksText: formatMarks(detail, marks),
      markCount: marks.length,
    };
  },
});
