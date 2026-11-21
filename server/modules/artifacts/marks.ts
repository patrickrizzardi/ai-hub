import { Op } from 'sequelize';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import ArtifactBoard from '../../database/models/ArtifactBoard';
import ArtifactBoardFrame from '../../database/models/ArtifactBoardFrame';
import ArtifactMark from '../../database/models/ArtifactMark';
import { ArtifactMarkInputSchema } from '../../../shared/validation/Artifact';
import type { ArtifactMarkView } from '../../../shared/validation/Artifact';
import { viewOfMark } from './artifacts';
import {
  ArtifactError,
  attempt,
  checkArtifactId,
  checkBoardId,
  invalidField,
  noSuchArtifact,
  noSuchBoard,
  noSuchMark,
  parseInput,
} from './errors';
import type { ArtifactResult } from './errors';

/*
 * The marks the owner draws on an artifact (shared/validation/Artifact.ts). Every function takes
 * the user and answers an ArtifactResult, as artifacts.ts does. A mark is written once, pinned to
 * the version it was drawn on, and is unsent until the owner's next chat message that names the
 * artifact takes it (claimUnsentMarks); a mark already sent cannot be deleted, since the agent has
 * read it.
 */

// Saves a mark and answers the full row. The artifact's row is locked while the mark's number (the
// next one of the artifact) is worked out, so two marks at once get two numbers.
export const createMark = async (
  userId: number,
  artifactId: string,
  body: unknown,
): Promise<ArtifactResult<ArtifactMarkView>> => {
  const parsed = parseInput(ArtifactMarkInputSchema, body);
  if (!parsed.ok) return parsed;
  const { version, shape, comment, elementSelector, elementSnippet } = parsed.value;
  return attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkArtifactId(artifactId);
      const artifact = await Artifact.findOne({
        where: { id: artifactId, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (artifact === null) throw noSuchArtifact();
      if (version > artifact.latestVersion) {
        throw invalidField('version', `This artifact has versions 1 to ${artifact.latestVersion}`);
      }
      const last = (await ArtifactMark.max('number', {
        where: { artifactId },
        transaction,
      })) as number | null;
      const row = await ArtifactMark.create(
        {
          artifactId,
          userId,
          number: (last ?? 0) + 1,
          version,
          shape,
          comment,
          elementSelector: elementSelector ?? null,
          elementSnippet: elementSnippet ?? null,
        },
        { transaction },
      );
      return viewOfMark(row);
    }),
  );
};

// Deletes an unsent mark and answers it; a mark that was sent to an agent is a 'conflict'.
export const deleteMark = async (
  userId: number,
  artifactId: string,
  markId: number,
): Promise<ArtifactResult<ArtifactMarkView>> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkArtifactId(artifactId);
      const row = await ArtifactMark.findOne({
        where: { id: markId, artifactId, userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (row === null) throw noSuchMark();
      if (row.sentAt !== null) {
        throw new ArtifactError('This mark was already sent to an agent', 'conflict');
      }
      await row.destroy({ transaction });
      return viewOfMark(row);
    }),
  );

// The artifact's marks, oldest first: all, or only the unsent ones.
export const listMarks = async (
  userId: number,
  artifactId: string,
  options: { unsentOnly?: boolean } = {},
): Promise<ArtifactResult<Array<ArtifactMarkView>>> =>
  attempt(async () => {
    checkArtifactId(artifactId);
    const artifact = await Artifact.findOne({
      attributes: ['id'],
      where: { id: artifactId, userId },
    });
    if (artifact === null) throw noSuchArtifact();
    const rows = await ArtifactMark.findAll({
      where: {
        artifactId,
        ...(options.unsentOnly === true ? { sentAt: { [Op.is]: null } } : {}),
      },
      order: [['number', 'ASC']],
    });
    return rows.map(viewOfMark);
  });

/*
 * Takes every unsent mark of the artifact for a message to `sessionId`: one transaction selects them
 * with their rows locked and sets sentAt and sentSessionId, so a mark goes with exactly one
 * message however many are sent at once. Answers the artifact's title and latest version (for the
 * block's header) and the marks as they now are, oldest first; none is an empty list.
 */
export const claimUnsentMarks = async (
  userId: number,
  artifactId: string,
  sessionId: string,
): Promise<
  ArtifactResult<{
    artifact: { id: string; title: string; latestVersion: number };
    marks: Array<ArtifactMarkView>;
  }>
> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkArtifactId(artifactId);
      const artifact = await Artifact.findOne({ where: { id: artifactId, userId }, transaction });
      if (artifact === null) throw noSuchArtifact();
      const rows = await ArtifactMark.findAll({
        where: { artifactId, sentAt: { [Op.is]: null } },
        order: [['number', 'ASC']],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const sentAt = new Date();
      const marks: Array<ArtifactMarkView> = [];
      for (const row of rows) {
        const sent = await row.update({ sentAt, sentSessionId: sessionId }, { transaction });
        marks.push(viewOfMark(sent));
      }
      return {
        artifact: { id: artifact.id, title: artifact.title, latestVersion: artifact.latestVersion },
        marks,
      };
    }),
  );

/*
 * claimUnsentMarks for every frame's artifact of a board, in one transaction: a message to
 * `sessionId` takes all of them or none. Answers one entry per artifact that has unsent marks, in
 * the order the frames were placed, each as claimUnsentMarks answers; a board with no unsent marks
 * gives an empty list. A board that is not the user's is a 'notFound'. O(marks) time and memory.
 */
export const claimUnsentMarksOfBoard = async (
  userId: number,
  boardId: string,
  sessionId: string,
): Promise<
  ArtifactResult<
    Array<{
      artifact: { id: string; title: string; latestVersion: number };
      marks: Array<ArtifactMarkView>;
    }>
  >
> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkBoardId(boardId);
      const board = await ArtifactBoard.findOne({ where: { id: boardId, userId }, transaction });
      if (board === null) throw noSuchBoard();
      const frames = await ArtifactBoardFrame.findAll({
        where: { boardId },
        order: [
          ['createdAt', 'ASC'],
          ['artifactId', 'ASC'],
        ],
        transaction,
      });
      const artifacts = await Artifact.findAll({
        where: { id: { [Op.in]: frames.map((frame) => frame.artifactId) }, userId },
        transaction,
      });
      const rows = await ArtifactMark.findAll({
        where: {
          artifactId: { [Op.in]: artifacts.map((artifact) => artifact.id) },
          sentAt: { [Op.is]: null },
        },
        order: [['number', 'ASC']],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const sentAt = new Date();
      const marksByArtifact = new Map<string, Array<ArtifactMarkView>>();
      for (const row of rows) {
        const sent = await row.update({ sentAt, sentSessionId: sessionId }, { transaction });
        marksByArtifact.set(row.artifactId, [
          ...(marksByArtifact.get(row.artifactId) ?? []),
          viewOfMark(sent),
        ]);
      }
      const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
      return frames.flatMap((frame) => {
        const artifact = artifactById.get(frame.artifactId);
        const marks = marksByArtifact.get(frame.artifactId);
        if (artifact === undefined || marks === undefined) return [];
        return [
          {
            artifact: {
              id: artifact.id,
              title: artifact.title,
              latestVersion: artifact.latestVersion,
            },
            marks,
          },
        ];
      });
    }),
  );

// Gives marks back as unsent, for a message to `sessionId` that was refused after it took them.
// Only marks still sent to that session are touched.
export const releaseMarks = async (
  userId: number,
  sessionId: string,
  marks: ReadonlyArray<ArtifactMarkView>,
): Promise<ArtifactResult<number>> =>
  attempt(async () => {
    if (marks.length === 0) return 0;
    const [released] = await ArtifactMark.update(
      { sentAt: null, sentSessionId: null },
      {
        where: {
          userId,
          id: { [Op.in]: marks.map((mark) => mark.id) },
          sentSessionId: sessionId,
        },
      },
    );
    return released;
  });
