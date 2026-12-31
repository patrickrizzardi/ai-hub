import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import ArtifactMark from '../../database/models/ArtifactMark';
import { ArtifactMarkInputSchema } from '../../../shared/validation/Artifact';
import type { ArtifactMarkView, MarkChange, MarkShape } from '../../../shared/validation/Artifact';
import type { ArtifactMarkRow } from '../../database/models/ArtifactMark';
import { isShownToOwner, markChange } from './markChange';
import { frameExistsAt, frameNamesOf } from './frames';
import type { FrameNames } from './frames';
import { viewOfMark } from './markView';
import {
  attempt,
  checkArtifactId,
  invalidField,
  noSuchArtifact,
  noSuchFrame,
  parseInput,
} from './errors';
import type { ArtifactResult } from './errors';
import { findOwned } from '../findOwned';

/*
 * The marks the owner draws on an artifact (shared/validation/Artifact.ts). Every function takes
 * the user and answers an ArtifactResult, as artifacts.ts does. A mark is written once, pinned to
 * the version and the frame it was drawn on, and is unsent until the owner's next chat message that names the
 * artifact takes it (claimUnsentMarks). Editing and deleting are in markEdits.ts.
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

// The artifact's marks, oldest first: all the owner sees, or only those the next send carries.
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
    const rows = await ArtifactMark.findAll({ where: { artifactId }, order: [['number', 'ASC']] });
    return rows
      .filter((row) =>
        options.unsentOnly === true ? markChange(row) !== null : isShownToOwner(row),
      )
      .map(viewOfMark);
  });

export interface MarkSendState {
  id: number;
  sentAt: Date | null;
  sentComment: string | null;
  sentShape: MarkShape | null;
  sentSessionId: string | null;
  deletionSentAt: Date | null;
}

const sendStateOf = (row: ArtifactMark): MarkSendState => ({
  id: row.id,
  sentAt: row.sentAt,
  sentComment: row.sentComment,
  sentShape: row.sentShape,
  sentSessionId: row.sentSessionId,
  deletionSentAt: row.deletionSentAt,
});

const claimedFields = (
  row: ArtifactMark,
  change: MarkChange,
  now: Date,
  sessionId: string | null,
): Partial<ArtifactMarkRow> => {
  if (change === 'deleted') return { deletionSentAt: now, sentSessionId: sessionId };
  return {
    sentAt: row.sentAt ?? now,
    sentComment: row.comment,
    sentShape: row.shape,
    sentSessionId: sessionId,
  };
};

/*
 * Takes what the next send carries for the artifact: its new, changed and deleted marks (markChange).
 * One transaction locks the artifact's marks and records, per mark, what the agent now has: a new
 * or changed mark's text and shape (sentAt only the first time), a deleted mark's deletionSentAt.
 * A mark goes with exactly one message however many are sent at once. Answers the artifact's title
 * and latest version (for the block's header), the marks as claimed (each view carries the change
 * it was claimed as, and for a changed or deleted mark `sent`, what the agent read before), oldest
 * first, what each held before (to give back), and the frames' names the block groups them by.
 */
export const claimUnsentMarks = async (
  userId: number,
  artifactId: string,
  sessionId: string | null,
): Promise<
  ArtifactResult<{
    artifact: { id: string; title: string; latestVersion: number };
    marks: Array<ArtifactMarkView>;
    previous: Array<MarkSendState>;
    frameNames: FrameNames;
  }>
> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      checkArtifactId(artifactId);
      const artifact = await findOwned(
        Artifact,
        { id: artifactId, userId, transaction },
        noSuchArtifact,
      );
      const rows = await ArtifactMark.findAll({
        where: { artifactId },
        order: [['number', 'ASC']],
        lock: transaction.LOCK.UPDATE,
        transaction,
      });
      const now = new Date();
      const marks: Array<ArtifactMarkView> = [];
      const previous: Array<MarkSendState> = [];
      for (const row of rows) {
        const change = markChange(row);
        if (change === null) continue;
        const before = viewOfMark(row);
        previous.push(sendStateOf(row));
        await row.update(claimedFields(row, change, now, sessionId), { transaction });
        marks.push({ ...before, change, sentAt: before.sentAt ?? now, sentSessionId: sessionId });
      }
      return {
        artifact: { id: artifact.id, title: artifact.title, latestVersion: artifact.latestVersion },
        marks,
        previous,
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

// Gives marks back as they were before a message to `sessionId` took them, because the message was
// refused. Only marks still sent to that session are touched.
export const releaseMarks = async (
  userId: number,
  sessionId: string | null,
  previous: ReadonlyArray<MarkSendState>,
): Promise<ArtifactResult<number>> =>
  attempt(async () =>
    sequelize.transaction(async (transaction) => {
      let released = 0;
      for (const { id, ...state } of previous) {
        const [count] = await ArtifactMark.update(state, {
          where: { id, userId, sentSessionId: sessionId },
          transaction,
        });
        released += count;
      }
      return released;
    }),
  );

export interface OutsideMarkInput {
  userId: number;
  artifactId: string;
  shareId: string;
  submissionId: string;
  authorEmail: string | null;
  authorName: string | null;
  guestId: string | null;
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
          authorName: input.authorName,
          guestId: input.guestId,
          shareId: input.shareId,
          submissionId: input.submissionId,
        },
        { transaction },
      );
      return viewOfMark(row);
    }),
  );
