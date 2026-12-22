import { isHubFrameKind } from '../../../shared/validation/Artifact';
import type { ArtifactFrameView } from '../../../shared/validation/Artifact';
import { redactError } from '../../database/rehearsal-guards';
import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import { createArtifact, getArtifact, updateArtifact } from '../artifacts/artifacts';
import type { ArtifactActor, ArtifactWritten as ModuleWritten } from '../artifacts/artifacts';
import type { ArtifactError, ArtifactResult } from '../artifacts/errors';
import { artifactIdOf, artifactLink, formatMarks } from '../artifacts/format';
import { takeInOutsideMarks } from '../artifacts';
import { frameNamesOf } from '../artifacts/frames';
import { HubToolError } from '../claude/tools/contract';
import type { ArtifactOps, ArtifactWritten } from '../claude/tools/artifactOps';
import type { HubCaller } from '../claude/tools/contract';
import { driveLogOfArtifact, proofFramesForAgent } from '../artifacts/proof/view';
import { currentRedactor } from '../secrets/userRedactor';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operations behind artifact_create, artifact_update and artifact_read
 * (claude/tools/artifacts.ts), bound to the calling session, its user and its agent: the grant is
 * checked again on every call (hubGrant.ts), and the module (artifacts/) is always called with the
 * caller's own user, so an artifact of another user is "No such artifact". A refusal of the module
 * is shown to the agent as a HubToolError, with the field issues in its message. Any other failure (a
 * database error) is logged whole and shown to the agent as a HubToolError naming the reason, cut
 * by redactError (no DETAIL line, nothing from the first quote on) and scrubbed of the user's
 * secrets, never as the tool's generic "could not do this" text and never as a raw stack.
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

// Runs the op; an error that is not already a refusal the agent reads becomes one that names why.
const readable = async <T>(
  { userId }: Caller,
  toolName: string,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HubToolError) throw error;
    console.error(`${toolName}: unexpected error`, error);
    throw new HubToolError(
      `The hub failed while doing this: ${currentRedactor(userId).text(redactError(error))}`,
    );
  }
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

const repoFrameText = ({ repo, content }: ArtifactFrameView): string => {
  if (repo === null) return content;
  const where = `project ${repo.projectName ?? repo.projectId ?? 'deleted'}, ${repo.path}, ${repo.ref === null ? "the project's default branch" : `ref ${repo.ref}`}`;
  if (repo.problem !== null) return `(repo frame: ${where}. Not shown: ${repo.problem})`;
  return `(repo frame: ${where}, shown at commit ${repo.sha ?? ''}; the file is read when the frame is read)\n${content}`;
};

const frameText = (frame: ArtifactFrameView, proofText: Map<string, string>): string =>
  isHubFrameKind(frame.kind) ? (proofText.get(frame.id) ?? '') : repoFrameText(frame);

const writtenOf = (written: ModuleWritten): ArtifactWritten => ({
  id: written.artifact.id,
  version: written.version,
  link: artifactLink(written.artifact.id),
  frames: written.frames,
  shares: written.shares,
});

export const artifactOps = (caller: Caller): ArtifactOps => ({
  artifactCreate: async ({ title, projectId, frames }) =>
    readable(caller, 'artifact_create', async () => {
      await stillGranted(caller, 'mcp__hub__artifact_create');
      // left out: the project the session is in now (change_project may have moved it)
      const filedUnder =
        projectId === undefined
          ? (await ownedSession(caller.userId, caller.sessionId)).projectId
          : projectId;
      return writtenOf(
        valueOf(await createArtifact(actorOf(caller), { title, projectId: filedUnder, frames })),
      );
    }),

  artifactUpdate: async ({ artifact, ...changes }) =>
    readable(caller, 'artifact_update', async () => {
      await stillGranted(caller, 'mcp__hub__artifact_update');
      return writtenOf(valueOf(await updateArtifact(actorOf(caller), idOf(artifact), changes)));
    }),

  artifactRead: async ({ artifact, version, unsentMarksOnly }) =>
    readable(caller, 'artifact_read', async () => {
      await stillGranted(caller, 'mcp__hub__artifact_read');
      const id = idOf(artifact);
      const intakeProblems = await takeInOutsideMarks({ artifactId: id, userId: caller.userId });
      const detail = valueOf(
        await getArtifact(
          caller.userId,
          id,
          version === undefined ? {} : { version: String(version) },
          { unsentMarksOnly: unsentMarksOnly === true },
        ),
      );
      const shownMarks =
        unsentMarksOnly === true
          ? detail.marks
          : detail.marks.filter((mark) => mark.deletedAt === null);
      const [project, creator, frameNames, proofFrames, driveLog] = await Promise.all([
        detail.projectId === null ? null : Project.findByPk(detail.projectId),
        detail.createdByAgentId === null
          ? null
          : Agent.findOne({ where: { id: detail.createdByAgentId, userId: caller.userId } }),
        frameNamesOf(detail.id),
        proofFramesForAgent(caller.userId, detail.frames),
        driveLogOfArtifact(caller.userId, detail.id),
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
          content: frameText(frame, proofFrames.textByFrameId),
        })),
        marksText: formatMarks(detail, shownMarks, frameNames, {
          deltas: unsentMarksOnly === true,
        }),
        markCount: shownMarks.length,
        intakeProblems,
        images: proofFrames.images,
        notShown: proofFrames.notShown,
        driveLog,
      };
    }),
});
