import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import ArtifactBoard from '../../database/models/ArtifactBoard';
import ArtifactBoardFrame from '../../database/models/ArtifactBoardFrame';
import ArtifactMark from '../../database/models/ArtifactMark';
import * as v from 'valibot';
import {
  ArtifactBoardListQuerySchema,
  ArtifactBoardTitleSchema,
  BOARD_FRAME_CALL_MAX,
  FramePatchSchema,
  PartialPlacementSchema,
} from '../../../shared/validation/ArtifactBoard';
import type {
  ArtifactBoardListItem,
  ArtifactBoardView,
  PartialPlacement,
} from '../../../shared/validation/ArtifactBoard';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { hasListener, publishRowUpdated } from '../library/rowUpdated';
import { checkProject, viewOfArtifact, viewOfMark } from './artifacts';
import type { ArtifactActor } from './artifacts';
import { addFrame, lockBoard, moveFrame, removeFrame } from './boardFrames';
import { attempt, checkBoardId, fail, invalidField, noSuchBoard, parseInput } from './errors';
import type { ArtifactResult } from './errors';

/*
 * A user's artifact boards (shared/validation/ArtifactBoard.ts): create, list, read, and change
 * the frames. Every function takes the user and filters on it, so a board of someone else is a
 * 'notFound', the same as one that does not exist, and every function answers an ArtifactResult
 * (errors.ts): nothing is thrown past this module. Any change to a board or its frames, here or
 * through an artifact made onto a board (artifacts.ts), ends in `publishBoard`, which pushes the
 * full board to the owner's open clients as a 'rowUpdated' artifactBoard message. A frame is an
 * artifact placed on the board, never a copy of it.
 */

export const viewOfBoard = async (
  board: ArtifactBoard,
  transaction?: Transaction,
): Promise<ArtifactBoardView> => {
  const frames = await ArtifactBoardFrame.findAll({
    where: { boardId: board.id },
    order: [
      ['createdAt', 'ASC'],
      ['artifactId', 'ASC'],
    ],
    ...(transaction === undefined ? {} : { transaction }),
  });
  const artifacts = await Artifact.findAll({
    where: { id: { [Op.in]: frames.map((frame) => frame.artifactId) } },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
  return {
    id: board.id,
    userId: board.userId,
    projectId: board.projectId,
    title: board.title,
    createdBySessionId: board.createdBySessionId,
    createdByAgentId: board.createdByAgentId,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    frames: frames.flatMap((frame) => {
      const artifact = artifactById.get(frame.artifactId);
      // the foreign key keeps every frame's artifact; a frame whose artifact vanished mid-read is skipped
      if (artifact === undefined) return [];
      return [
        {
          artifact: viewOfArtifact(artifact),
          x: frame.x,
          y: frame.y,
          width: frame.width,
          height: frame.height,
          createdAt: frame.createdAt,
        },
      ];
    }),
  };
};

/*
 * Pushes the board's current state to its owner's open clients. Nothing is read when nobody
 * listens; a failed read is logged, never thrown, since it comes after a write that has happened
 * and a client reloads over GET on connecting.
 */
export const publishBoard = async (userId: number, boardId: string): Promise<void> => {
  if (!hasListener(userId)) return;
  try {
    const board = await ArtifactBoard.findOne({ where: { id: boardId, userId } });
    if (board === null) return;
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'artifactBoard',
      row: await viewOfBoard(board),
    });
  } catch (error) {
    console.error('Publishing an artifact board failed', error);
  }
};

const CreateSchema = v.object({ title: ArtifactBoardTitleSchema });

/* Makes an empty board and answers it. `projectId` null is no project; the project must be the user's. */
export const createBoard = async (
  actor: ArtifactActor,
  input: { title: string; projectId: number | null },
): Promise<ArtifactResult<ArtifactBoardView>> => {
  const parsed = parseInput(CreateSchema, input);
  if (!parsed.ok) return parsed;
  const result = await attempt(async () => {
    await checkProject(actor.userId, input.projectId);
    const board = await ArtifactBoard.create({
      userId: actor.userId,
      projectId: input.projectId,
      title: parsed.value.title,
      createdBySessionId: actor.sessionId,
      createdByAgentId: actor.agentId,
    });
    return viewOfBoard(board);
  });
  if (result.ok) await publishBoard(actor.userId, result.value.id);
  return result;
};

/*
 * The user's boards, newest edit first, with the number of frames and none of them. projectId (a
 * number, or null for none) narrows to that project; left out, every board.
 */
export const listBoards = async (
  userId: number,
  query: unknown,
): Promise<ArtifactResult<Array<ArtifactBoardListItem>>> => {
  const parsed = parseInput(ArtifactBoardListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { projectId } = parsed.value;
  return attempt(async () => {
    const boards = await ArtifactBoard.findAll({
      where: { userId, ...(projectId === undefined ? {} : { projectId }) },
      order: [
        ['updatedAt', 'DESC'],
        ['id', 'ASC'],
      ],
    });
    const counts = await ArtifactBoardFrame.count({
      where: { boardId: { [Op.in]: boards.map((board) => board.id) } },
      group: ['boardId'],
    });
    const frameCountByBoard = new Map(
      counts.map((entry) => [String(entry['boardId']), entry.count]),
    );
    return boards.map((board) => ({
      id: board.id,
      userId: board.userId,
      projectId: board.projectId,
      title: board.title,
      createdBySessionId: board.createdBySessionId,
      createdByAgentId: board.createdByAgentId,
      createdAt: board.createdAt,
      updatedAt: board.updatedAt,
      frameCount: frameCountByBoard.get(board.id) ?? 0,
    }));
  });
};

const findBoard = async (userId: number, boardId: string): Promise<ArtifactBoard> => {
  checkBoardId(boardId);
  const board = await ArtifactBoard.findOne({ where: { id: boardId, userId } });
  if (board === null) throw noSuchBoard();
  return board;
};

// One board with its frames (each its artifact without content, and its placement).
export const getBoard = async (
  userId: number,
  boardId: string,
): Promise<ArtifactResult<ArtifactBoardView>> =>
  attempt(async () => viewOfBoard(await findBoard(userId, boardId)));

/*
 * One board with its frames and, for each frame's artifact, the marks not yet sent to an agent
 * (oldest first; an artifact with none has no entry). What artifact_board_read shows.
 */
export const getBoardWithUnsentMarks = async (
  userId: number,
  boardId: string,
): Promise<
  ArtifactResult<{ board: ArtifactBoardView; unsent: Map<string, Array<ArtifactMarkView>> }>
> =>
  attempt(async () => {
    const board = await viewOfBoard(await findBoard(userId, boardId));
    const rows = await ArtifactMark.findAll({
      where: {
        artifactId: { [Op.in]: board.frames.map((frame) => frame.artifact.id) },
        sentAt: { [Op.is]: null },
      },
      order: [['number', 'ASC']],
    });
    const unsent = new Map<string, Array<ArtifactMarkView>>();
    for (const row of rows) {
      unsent.set(row.artifactId, [...(unsent.get(row.artifactId) ?? []), viewOfMark(row)]);
    }
    return { board, unsent };
  });

// The owner's drag and resize of one frame; answers the full board.
export const patchFrame = async (
  userId: number,
  boardId: string,
  artifactId: string,
  body: unknown,
): Promise<ArtifactResult<ArtifactBoardView>> => {
  const parsed = parseInput(FramePatchSchema, body);
  if (!parsed.ok) return parsed;
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const board = await lockBoard(userId, boardId, transaction);
      await moveFrame(board, artifactId, parsed.value, transaction);
      return viewOfBoard(await board.reload({ transaction }), transaction);
    }),
  );
  if (result.ok) await publishBoard(userId, boardId);
  return result;
};

const ArtifactIdSchema = v.pipe(v.string(), v.uuid('Must be an artifact id (a uuid)'));

const FrameChangesSchema = v.strictObject({
  remove: v.optional(v.pipe(v.array(ArtifactIdSchema), v.maxLength(BOARD_FRAME_CALL_MAX))),
  move: v.optional(
    v.pipe(
      v.array(
        v.pipe(
          v.strictObject({ artifactId: ArtifactIdSchema, ...PartialPlacementSchema.entries }),
          v.check(
            (frame) =>
              frame.x !== undefined ||
              frame.y !== undefined ||
              frame.width !== undefined ||
              frame.height !== undefined,
            'Give at least one of x, y, width, height',
          ),
        ),
      ),
      v.maxLength(BOARD_FRAME_CALL_MAX),
    ),
  ),
  add: v.optional(
    v.pipe(
      v.array(v.strictObject({ artifactId: ArtifactIdSchema, ...PartialPlacementSchema.entries })),
      v.maxLength(BOARD_FRAME_CALL_MAX),
    ),
  ),
});

export interface FrameChanges {
  remove?: ReadonlyArray<string>;
  move?: ReadonlyArray<{ artifactId: string } & PartialPlacement>;
  add?: ReadonlyArray<{ artifactId: string } & PartialPlacement>;
}

const placementOfEntry = ({
  artifactId: _artifactId,
  ...placement
}: { artifactId: string } & PartialPlacement): PartialPlacement => placement;

/*
 * The agent's frame edits in one transaction, so a refusal anywhere leaves the board as it was:
 * first `remove`, then `move`, then `add` (an artifact can be removed and added again in one call;
 * an add that is not placed is auto-placed right of the rightmost frame, one after another).
 * Answers the full board. O(changes * frames) time.
 */
export const changeFrames = async (
  userId: number,
  boardId: string,
  changes: FrameChanges,
): Promise<ArtifactResult<ArtifactBoardView>> => {
  const parsed = parseInput(FrameChangesSchema, changes);
  if (!parsed.ok) return parsed;
  const { remove = [], move = [], add = [] } = parsed.value;
  if (remove.length + move.length + add.length === 0) {
    return fail(invalidField('', 'Give at least one of add, move, remove'));
  }
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const board = await lockBoard(userId, boardId, transaction);
      for (const artifactId of remove) await removeFrame(board, artifactId, transaction);
      for (const entry of move) {
        await moveFrame(board, entry.artifactId, placementOfEntry(entry), transaction);
      }
      for (const entry of add) {
        await addFrame(board, entry.artifactId, placementOfEntry(entry), transaction);
      }
      return viewOfBoard(await board.reload({ transaction }), transaction);
    }),
  );
  if (result.ok) await publishBoard(userId, boardId);
  return result;
};
