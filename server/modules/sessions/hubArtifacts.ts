import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { createArtifact, getArtifact, updateArtifact } from '../artifacts/artifacts';
import {
  changeFrames,
  createBoard,
  getBoardWithUnsentMarks,
  publishBoard,
} from '../artifacts/boards';
import type { ArtifactBoardView, PartialPlacement } from '../../../shared/validation/ArtifactBoard';
import { artifactBoardLink } from '../../../shared/validation/ArtifactBoard';
import type { ArtifactActor } from '../artifacts/artifacts';
import type { ArtifactError, ArtifactResult } from '../artifacts/errors';
import {
  artifactIdOf,
  artifactLink,
  boardIdOf,
  formatMarks,
  isBoardLink,
} from '../artifacts/format';
import { HubToolError } from '../claude/tools/contract';
import type { ArtifactOps, BoardAnswer } from '../claude/tools/artifactOps';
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
  if (isBoardLink(reference)) {
    throw new HubToolError(
      `${JSON.stringify(reference)} is a board link, not an artifact. Read a board with artifact_board_read; read one of its frames with artifact_read by the frame's artifact id.`,
    );
  }
  const id = artifactIdOf(reference);
  if (id === null) {
    throw new HubToolError(
      `${JSON.stringify(reference)} is not an artifact id or link. Give the id (a uuid) or a link ending /artifacts/<id>.`,
    );
  }
  return id;
};

const boardIdFrom = (reference: string): string => {
  const id = boardIdOf(reference);
  if (id === null) {
    throw new HubToolError(
      `${JSON.stringify(reference)} is not a board id or link. Give the id (a uuid) or a link ending /artifacts/boards/<id>.`,
    );
  }
  return id;
};

// The placement fields a request names; the ones left out stay out (they are auto-placed or kept).
const placementIn = (request: PartialPlacement): PartialPlacement => ({
  ...(request.x === undefined ? {} : { x: request.x }),
  ...(request.y === undefined ? {} : { y: request.y }),
  ...(request.width === undefined ? {} : { width: request.width }),
  ...(request.height === undefined ? {} : { height: request.height }),
});

const answerOfBoard = async (
  board: ArtifactBoardView,
  unsent: ReadonlyMap<string, ReadonlyArray<ArtifactMarkView>>,
): Promise<BoardAnswer> => {
  const project = board.projectId === null ? null : await Project.findByPk(board.projectId);
  return {
    id: board.id,
    title: board.title,
    link: artifactBoardLink(board.id),
    projectName: project?.name ?? null,
    frames: board.frames.map((frame) => {
      const marks = unsent.get(frame.artifact.id) ?? [];
      return {
        artifactId: frame.artifact.id,
        title: frame.artifact.title,
        kind: frame.artifact.kind,
        latestVersion: frame.artifact.latestVersion,
        link: artifactLink(frame.artifact.id),
        placement: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
        marksText: formatMarks(frame.artifact, marks),
        markCount: marks.length,
      };
    }),
  };
};

export const artifactOps = (caller: Caller): ArtifactOps => ({
  artifactCreate: async ({ title, kind, content, projectId, board, ...placement }) => {
    await stillGranted(caller, 'mcp__hub__artifact_create');
    const placed = placementIn(placement);
    if (board === undefined && Object.keys(placed).length > 0) {
      throw new HubToolError(
        'x, y, width and height place the artifact on a board: give board too.',
      );
    }
    const boardId = board === undefined ? undefined : boardIdFrom(board);
    // left out: the project the session is in now (change_project may have moved it)
    const filedUnder =
      projectId === undefined
        ? (await ownedSession(caller.userId, caller.sessionId)).projectId
        : projectId;
    const made = valueOf(
      await createArtifact(actorOf(caller), {
        title,
        kind,
        content,
        projectId: filedUnder,
        ...(boardId === undefined ? {} : { placeOn: { boardId, placement: placed } }),
      }),
    );
    const written = { id: made.id, version: made.latestVersion, link: artifactLink(made.id) };
    if (boardId === undefined) return written;
    await publishBoard(caller.userId, boardId);
    const frame = valueOf(await getBoardWithUnsentMarks(caller.userId, boardId)).board.frames.find(
      (candidate) => candidate.artifact.id === made.id,
    );
    if (frame === undefined) throw new Error('A frame just placed is missing from its board');
    return {
      ...written,
      placedOn: {
        boardId,
        boardLink: artifactBoardLink(boardId),
        placement: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
      },
    };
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

  artifactBoardCreate: async ({ title, projectId }) => {
    await stillGranted(caller, 'mcp__hub__artifact_board_create');
    const filedUnder =
      projectId === undefined
        ? (await ownedSession(caller.userId, caller.sessionId)).projectId
        : projectId;
    const made = valueOf(await createBoard(actorOf(caller), { title, projectId: filedUnder }));
    return { id: made.id, link: artifactBoardLink(made.id) };
  },

  artifactBoardFrames: async ({ board, add, move, remove }) => {
    await stillGranted(caller, 'mcp__hub__artifact_board_frames');
    const boardId = boardIdFrom(board);
    const entryOf = ({
      artifact,
      ...placement
    }: { artifact: string } & PartialPlacement): { artifactId: string } & PartialPlacement => ({
      artifactId: idOf(artifact),
      ...placementIn(placement),
    });
    valueOf(
      await changeFrames(caller.userId, boardId, {
        add: (add ?? []).map(entryOf),
        move: (move ?? []).map(entryOf),
        remove: (remove ?? []).map(idOf),
      }),
    );
    const read = valueOf(await getBoardWithUnsentMarks(caller.userId, boardId));
    return answerOfBoard(read.board, read.unsent);
  },

  artifactBoardRead: async ({ board }) => {
    await stillGranted(caller, 'mcp__hub__artifact_board_read');
    const read = valueOf(await getBoardWithUnsentMarks(caller.userId, boardIdFrom(board)));
    return answerOfBoard(read.board, read.unsent);
  },
});
