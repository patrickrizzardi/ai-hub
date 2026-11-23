import { Op } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import type { ArtifactRow } from '../../database/models/Artifact';
import ArtifactMark from '../../database/models/ArtifactMark';
import ArtifactVersion from '../../database/models/ArtifactVersion';
import Project from '../../database/models/Project';
import {
  ArtifactContentSchema,
  ArtifactKindSchema,
  ArtifactListQuerySchema,
  ArtifactReadQuerySchema,
  ArtifactTitleSchema,
} from '../../../shared/validation/Artifact';
import type {
  ArtifactDetailView,
  ArtifactKind,
  ArtifactMarkView,
  ArtifactView,
} from '../../../shared/validation/Artifact';
import * as v from 'valibot';
import type { PartialPlacement } from '../../../shared/validation/ArtifactBoard';
import { publishRowUpdated } from '../library/rowUpdated';
import { addFrame, lockBoard } from './boardFrames';
import { attempt, checkArtifactId, invalidField, noSuchArtifact, parseInput } from './errors';
import type { ArtifactResult } from './errors';

/*
 * A user's artifacts (shared/validation/Artifact.ts): create, update (a new version), read and
 * list. Every function takes the user and filters on it, so an artifact of someone else is a
 * 'notFound', the same as one that does not exist, and every function answers an ArtifactResult
 * (errors.ts): nothing is thrown past this module. Input is validated where it enters, with an
 * issue naming the field: the title, the kind, and a content of at most 2 MB.
 *
 * Who writes is `actor`: the session and agent of the tool call, kept on the artifact (its maker)
 * and on each version. Any agent of the user may update any artifact of the user. An update locks
 * the artifact's row, inserts version latestVersion + 1 and raises latestVersion in one
 * transaction, so two updates at once get two versions and a version is never overwritten.
 * Every create and update publishes the fresh row to the owner's open clients as a 'rowUpdated'
 * artifact message, which an open viewer answers by reloading.
 */

// Who wrote a version: the running tool call's session and agent.
export interface ArtifactActor {
  userId: number;
  sessionId: string;
  agentId: number | null;
}

export const viewOfArtifact = (row: ArtifactRow): ArtifactView => ({
  id: row.id,
  userId: row.userId,
  projectId: row.projectId,
  title: row.title,
  kind: row.kind,
  createdBySessionId: row.createdBySessionId,
  createdByAgentId: row.createdByAgentId,
  latestVersion: row.latestVersion,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const viewOfMark = (row: ArtifactMark): ArtifactMarkView => ({
  id: row.id,
  artifactId: row.artifactId,
  number: row.number,
  version: row.version,
  shape: row.shape,
  comment: row.comment,
  elementSelector: row.elementSelector,
  elementSnippet: row.elementSnippet,
  createdAt: row.createdAt,
  sentAt: row.sentAt,
  sentSessionId: row.sentSessionId,
});

const publishArtifact = (view: ArtifactView): void => {
  publishRowUpdated(view.userId, { type: 'rowUpdated', kind: 'artifact', row: view });
};

const CreateSchema = v.object({
  title: ArtifactTitleSchema,
  kind: ArtifactKindSchema,
  content: ArtifactContentSchema,
});

// projectId null is no project; the project must be the user's own.
export const checkProject = async (userId: number, projectId: number | null): Promise<void> => {
  if (projectId === null) return;
  const project = await Project.findOne({ attributes: ['id'], where: { id: projectId, userId } });
  if (project === null) throw invalidField('projectId', 'No such project');
};

/*
 * Makes an artifact with version 1 and answers its row. `projectId` null is none. O(content)
 * time and memory.
 */
export const createArtifact = async (
  actor: ArtifactActor,
  input: {
    title: string;
    kind: ArtifactKind;
    content: string;
    projectId: number | null;
    // a board of the user to place the new artifact on, in the same transaction: a board that does
    // not exist refuses the whole create. The caller publishes the board (boards.ts publishBoard).
    placeOn?: { boardId: string; placement: PartialPlacement };
  },
): Promise<ArtifactResult<ArtifactView>> => {
  const parsed = parseInput(CreateSchema, input);
  if (!parsed.ok) return parsed;
  const { title, kind, content } = parsed.value;
  const result = await attempt(async () => {
    await checkProject(actor.userId, input.projectId);
    return sequelize.transaction(async (transaction) => {
      const artifact = await Artifact.create(
        {
          userId: actor.userId,
          projectId: input.projectId,
          title,
          kind,
          createdBySessionId: actor.sessionId,
          createdByAgentId: actor.agentId,
          latestVersion: 1,
        },
        { transaction },
      );
      await ArtifactVersion.create(
        {
          artifactId: artifact.id,
          version: 1,
          userId: actor.userId,
          content,
          sessionId: actor.sessionId,
          agentId: actor.agentId,
        },
        { transaction },
      );
      if (input.placeOn !== undefined) {
        const board = await lockBoard(actor.userId, input.placeOn.boardId, transaction);
        await addFrame(board, artifact.id, input.placeOn.placement, transaction);
      }
      return viewOfArtifact(artifact);
    });
  });
  if (result.ok) publishArtifact(result.value);
  return result;
};

const UpdateSchema = v.object({
  content: ArtifactContentSchema,
  title: v.optional(ArtifactTitleSchema),
});

const lockArtifact = async (
  userId: number,
  id: string,
  transaction: Transaction,
): Promise<Artifact> => {
  checkArtifactId(id);
  const row = await Artifact.findOne({
    where: { id, userId },
    lock: transaction.LOCK.UPDATE,
    transaction,
  });
  if (row === null) throw noSuchArtifact();
  return row;
};

/*
 * Saves `content` as the artifact's next version, with a new title when one is given, and answers
 * the row with its new latestVersion. The earlier versions stay as they were.
 */
export const updateArtifact = async (
  actor: ArtifactActor,
  id: string,
  input: { content: string; title?: string | undefined },
): Promise<ArtifactResult<ArtifactView>> => {
  const parsed = parseInput(UpdateSchema, input);
  if (!parsed.ok) return parsed;
  const { content, title } = parsed.value;
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const artifact = await lockArtifact(actor.userId, id, transaction);
      const version = artifact.latestVersion + 1;
      await ArtifactVersion.create(
        {
          artifactId: artifact.id,
          version,
          userId: actor.userId,
          content,
          sessionId: actor.sessionId,
          agentId: actor.agentId,
        },
        { transaction },
      );
      const saved = await artifact.update(
        {
          latestVersion: version,
          ...(title === undefined ? {} : { title }),
          updatedAt: new Date(),
        },
        { transaction },
      );
      return viewOfArtifact(saved);
    }),
  );
  if (result.ok) publishArtifact(result.value);
  return result;
};

/*
 * The artifacts of the user, newest edit first, without content. projectId (a number, or null for
 * none) narrows to that project; left out, every artifact.
 */
export const listArtifacts = async (
  userId: number,
  query: unknown,
): Promise<ArtifactResult<Array<ArtifactView>>> => {
  const parsed = parseInput(ArtifactListQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  const { projectId } = parsed.value;
  const where: WhereOptions<ArtifactRow> = {
    userId,
    ...(projectId === undefined ? {} : { projectId }),
  };
  return attempt(async () =>
    (
      await Artifact.findAll({
        where,
        order: [
          ['updatedAt', 'DESC'],
          ['id', 'ASC'],
        ],
      })
    ).map(viewOfArtifact),
  );
};

/*
 * One artifact with a version's content, the list of versions and its marks (all of them, or only
 * those not yet sent when `unsentMarksOnly`), oldest first. `version` left out is the latest; a
 * version the artifact does not have is an 'invalid' refusal naming it.
 */
export const getArtifact = async (
  userId: number,
  id: string,
  query: unknown,
  options: { unsentMarksOnly?: boolean } = {},
): Promise<ArtifactResult<ArtifactDetailView>> => {
  const parsed = parseInput(ArtifactReadQuerySchema, query ?? {});
  if (!parsed.ok) return parsed;
  return attempt(async () => {
    checkArtifactId(id);
    const artifact = await Artifact.findOne({ where: { id, userId } });
    if (artifact === null) throw noSuchArtifact();
    const version = parsed.value.version ?? artifact.latestVersion;
    const [shown, versions, marks] = await Promise.all([
      ArtifactVersion.findOne({ where: { artifactId: artifact.id, version } }),
      ArtifactVersion.findAll({
        attributes: ['version', 'createdAt', 'sessionId', 'agentId'],
        where: { artifactId: artifact.id },
        order: [['version', 'ASC']],
      }),
      ArtifactMark.findAll({
        where: {
          artifactId: artifact.id,
          ...(options.unsentMarksOnly === true ? { sentAt: { [Op.is]: null } } : {}),
        },
        order: [['number', 'ASC']],
      }),
    ]);
    if (shown === null) {
      throw invalidField('version', `This artifact has versions 1 to ${artifact.latestVersion}`);
    }
    return {
      ...viewOfArtifact(artifact),
      version,
      content: shown.content,
      versions: versions.map((row) => ({
        version: row.version,
        createdAt: row.createdAt,
        sessionId: row.sessionId,
        agentId: row.agentId,
      })),
      marks: marks.map(viewOfMark),
    };
  });
};
