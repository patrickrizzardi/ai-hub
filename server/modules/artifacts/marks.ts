import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import ArtifactMark from '../../database/models/ArtifactMark';
import { ArtifactMarkInputSchema } from '../../../shared/validation/Artifact';
import type { ArtifactMarkView, MarkShape } from '../../../shared/validation/Artifact';
import { frameExistsAt, frameNamesOf } from './frames';
import type { FrameNames } from './frames';
import { viewOfMark } from './markView';
import {
  ArtifactError,
  attempt,
  checkArtifactId,
  invalidField,
  noSuchArtifact,
  noSuchFrame,
  noSuchMark,
  parseInput,
} from './errors';
import type { ArtifactResult } from './errors';

/*
 * The marks the owner draws on an artifact (shared/validation/Artifact.ts). Every function takes
 * the user and answers an ArtifactResult, as artifacts.ts does. A mark is written once, pinned to
 * the version and the frame it was drawn on, and is unsent until the owner's next chat message that names the
 * artifact takes it (claimUnsentMarks); a mark already sent cannot be deleted, since the agent has
 * read it.
 */

const nextMarkNumber = async (artifactId: string, transaction: Transaction): Promise<number> => {
  const last = (await ArtifactMark.max('number', {
    where: { artifactId },
    transaction,
  })) as number | null;
  return (last ?? 0) + 1;
};

// Saves a mark and answers the full row. The artifact's row is locked while the mark's number (the
// next one of the artifact) is worked out, so two marks at once get two numbers.
export const createMark = async (
  userId: number,
  artifactId: string,
  body: unknown,
): Promise<ArtifactResult<ArtifactMarkView>> => {
  const parsed = parseInput(ArtifactMarkInputSchema, body);
  if (!parsed.ok) return parsed;
  const { version, frameId, shape, comment, elementSelector, elementSnippet } = parsed.value;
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
      if (!(await frameExistsAt(artifactId, frameId, version, transaction))) {
        throw noSuchFrame(`No frame ${frameId} in this artifact at version ${version}`);
      }
      const row = await ArtifactMark.create(
        {
          artifactId,
          frameId,
          userId,
          number: await nextMarkNumber(artifactId, transaction),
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
 * block's header), the marks as they now are, oldest first (none is an empty list), and the frames'
 * names the block groups them by.
 */
export const claimUnsentMarks = async (
  userId: number,
  artifactId: string,
  sessionId: string | null,
): Promise<
  ArtifactResult<{
    artifact: { id: string; title: string; latestVersion: number };
    marks: Array<ArtifactMarkView>;
    frameNames: FrameNames;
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
        frameNames: await frameNamesOf(artifactId, transaction),
      };
    }),
  );

export const assignSentSession = async (
  userId: number,
  sessionId: string,
  marks: ReadonlyArray<ArtifactMarkView>,
): Promise<ArtifactResult<number>> =>
  attempt(async () => {
    if (marks.length === 0) return 0;
    const [assigned] = await ArtifactMark.update(
      { sentSessionId: sessionId },
      {
        where: {
          userId,
          id: { [Op.in]: marks.map((mark) => mark.id) },
          sentSessionId: { [Op.is]: null },
          sentAt: { [Op.not]: null },
        },
      },
    );
    return assigned;
  });

// Gives marks back as unsent, for a message to `sessionId` that was refused after it took them.
// Only marks still sent to that session are touched.
export const releaseMarks = async (
  userId: number,
  sessionId: string | null,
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

export interface OutsideMarkInput {
  userId: number;
  artifactId: string;
  shareId: string;
  submissionId: string;
  authorEmail: string;
  frameId: string;
  version: number;
  shape: MarkShape;
  comment: string;
  elementSelector: string | null;
  elementSnippet: string | null;
  createdAt: Date;
}

export const createOutsideMark = async (
  input: OutsideMarkInput,
): Promise<ArtifactResult<ArtifactMarkView | null>> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const artifact = await Artifact.findOne({
        where: { id: input.artifactId, userId: input.userId },
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      if (artifact === null) throw noSuchArtifact();
      const known = await ArtifactMark.count({
        where: { shareId: input.shareId, submissionId: input.submissionId },
        transaction,
      });
      if (known > 0) return null;
      if (input.version > artifact.latestVersion) {
        throw invalidField('version', `This artifact has versions 1 to ${artifact.latestVersion}`);
      }
      if (!(await frameExistsAt(input.artifactId, input.frameId, input.version, transaction))) {
        throw noSuchFrame(`No frame ${input.frameId} in this artifact at version ${input.version}`);
      }
      const row = await ArtifactMark.create(
        {
          artifactId: input.artifactId,
          frameId: input.frameId,
          userId: input.userId,
          number: await nextMarkNumber(input.artifactId, transaction),
          version: input.version,
          shape: input.shape,
          comment: input.comment,
          elementSelector: input.elementSelector,
          elementSnippet: input.elementSnippet,
          createdAt: input.createdAt,
          source: 'external',
          authorEmail: input.authorEmail,
          shareId: input.shareId,
          submissionId: input.submissionId,
        },
        { transaction },
      );
      return viewOfMark(row);
    }),
  );
