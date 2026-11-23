import type { Transaction } from 'sequelize';
import Artifact from '../../database/models/Artifact';
import ArtifactBoard from '../../database/models/ArtifactBoard';
import ArtifactBoardFrame from '../../database/models/ArtifactBoardFrame';
import {
  FramePlacementSchema,
  patchPlacement,
  placeNewFrame,
} from '../../../shared/validation/ArtifactBoard';
import type { FramePlacement, PartialPlacement } from '../../../shared/validation/ArtifactBoard';
import {
  ArtifactError,
  checkArtifactId,
  checkBoardId,
  invalidInput,
  noSuchArtifact,
  noSuchBoard,
  noSuchFrame,
} from './errors';
import * as v from 'valibot';

/*
 * The frame writes of a board, each inside a transaction the caller owns (boards.ts for the
 * owner's PATCH and the agent's artifact_board_frames, artifacts.ts for an artifact made straight
 * onto a board). They throw an ArtifactError to abandon the transaction, so nothing half-written
 * commits; the callers' `attempt` turns the throw into a refusal. Every function takes the user and
 * filters on it, so a board or artifact of someone else is a 'notFound'.
 */

const placementOf = (row: ArtifactBoardFrame): FramePlacement => ({
  x: row.x,
  y: row.y,
  width: row.width,
  height: row.height,
});

// The board's row, locked, so two frame changes at once are done one after the other.
export const lockBoard = async (
  userId: number,
  boardId: string,
  transaction: Transaction,
): Promise<ArtifactBoard> => {
  checkBoardId(boardId);
  const board = await ArtifactBoard.findOne({
    where: { id: boardId, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (board === null) throw noSuchBoard();
  return board;
};

// A placement the schema accepts, or the refusal naming the field; the sizes are checked here as
// well as by the database so the agent reads which field is wrong.
const checkedPlacement = (placement: FramePlacement): FramePlacement => {
  const parsed = v.safeParse(FramePlacementSchema, placement);
  if (!parsed.success) throw invalidInput(parsed.issues);
  return parsed.output;
};

// Raises the board's updatedAt: any change to a frame is an edit of the board.
export const touchBoard = async (board: ArtifactBoard, transaction: Transaction): Promise<void> => {
  await board.update({ updatedAt: new Date() }, { transaction });
};

/*
 * Puts the artifact on the locked board. `wanted` names the fields the caller chose; the others are
 * auto-placed right of the rightmost frame (placeNewFrame). An artifact already on the board is a
 * 'conflict'. O(frames) time and memory.
 */
export const addFrame = async (
  board: ArtifactBoard,
  artifactId: string,
  wanted: PartialPlacement,
  transaction: Transaction,
): Promise<void> => {
  checkArtifactId(artifactId);
  const artifact = await Artifact.findOne({
    attributes: ['id'],
    where: { id: artifactId, userId: board.userId },
    transaction,
  });
  if (artifact === null) throw noSuchArtifact();
  const frames = await ArtifactBoardFrame.findAll({ where: { boardId: board.id }, transaction });
  if (frames.some((frame) => frame.artifactId === artifactId)) {
    throw new ArtifactError(`Artifact ${artifactId} is already a frame of this board`, 'conflict');
  }
  const placement = checkedPlacement(placeNewFrame(frames.map(placementOf), wanted));
  await ArtifactBoardFrame.create(
    { boardId: board.id, artifactId, userId: board.userId, ...placement },
    { transaction },
  );
  await touchBoard(board, transaction);
};

// Moves or resizes a frame: the fields in `patch` change, the rest stay.
export const moveFrame = async (
  board: ArtifactBoard,
  artifactId: string,
  patch: PartialPlacement,
  transaction: Transaction,
): Promise<void> => {
  checkArtifactId(artifactId);
  const frame = await ArtifactBoardFrame.findOne({
    where: { boardId: board.id, artifactId },
    transaction,
  });
  if (frame === null) throw noSuchFrame();
  await frame.update(checkedPlacement(patchPlacement(placementOf(frame), patch)), { transaction });
  await touchBoard(board, transaction);
};

// Takes the artifact off the board; the artifact stays.
export const removeFrame = async (
  board: ArtifactBoard,
  artifactId: string,
  transaction: Transaction,
): Promise<void> => {
  checkArtifactId(artifactId);
  const removed = await ArtifactBoardFrame.destroy({
    where: { boardId: board.id, artifactId },
    transaction,
  });
  if (removed === 0) throw noSuchFrame();
  await touchBoard(board, transaction);
};
