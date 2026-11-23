import { Op } from 'sequelize';
import type { Transaction, WhereOptions } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Artifact from '../../database/models/Artifact';
import type { ArtifactRow } from '../../database/models/Artifact';
import ArtifactFrame from '../../database/models/ArtifactFrame';
import ArtifactFrameRevision from '../../database/models/ArtifactFrameRevision';
import ArtifactMark from '../../database/models/ArtifactMark';
import ArtifactVersion from '../../database/models/ArtifactVersion';
import Project from '../../database/models/Project';
import {
  ARTIFACT_FRAME_CALL_MAX,
  ArtifactContentSchema,
  ArtifactFrameLabelSchema,
  ArtifactFramePatchSchema,
  ArtifactFrameWidthSchema,
  ArtifactKindSchema,
  ArtifactListQuerySchema,
  ArtifactPartialLayoutSchema,
  ArtifactReadQuerySchema,
  ArtifactTitleSchema,
  patchFrameLayout,
  placeNewFrame,
} from '../../../shared/validation/Artifact';
import type {
  ArtifactDetailView,
  ArtifactFrameLayout,
  ArtifactFramePatch,
  ArtifactKind,
  ArtifactMarkView,
  ArtifactView,
} from '../../../shared/validation/Artifact';
import { publishRowUpdated } from '../library/rowUpdated';
import {
  attempt,
  checkArtifactId,
  checkFrameId,
  invalidField,
  noSuchArtifact,
  noSuchFrame,
  parseInput,
} from './errors';
import type { ArtifactResult } from './errors';
import { frameExistsAt, framesAt, frameStatesAt, summariesAtLatest } from './frames';
import type { FrameState, FrameSummary } from './frames';

/*
 * A user's artifacts (shared/validation/Artifact.ts): create, update (a new version), read, list
 * and the owner's frame moves. Every function takes the user and filters on it, so an artifact of
 * someone else is a 'notFound', the same as one that does not exist, and every function answers an
 * ArtifactResult (errors.ts): nothing is thrown past this module. Input is validated where it
 * enters, with an issue naming the field: the title, each frame's label, kind and content (at most
 * 2 MB) and width.
 *
 * An artifact is a canvas of frames. A version is the state of every frame: an update that adds,
 * edits or removes a frame inserts version latestVersion + 1 and, for each frame that changed, one
 * revision of it (frames.ts says how a frame at a version is read). A move, a width change or a new
 * title makes no version. Every write locks the artifact's row, so two updates at once get two
 * versions and a version is never overwritten.
 *
 * Who writes is `actor`: the session and agent of the tool call, kept on the artifact (its maker)
 * and on each version. Any agent of the user may update any artifact of the user. Every create,
 * update and frame move publishes the fresh row to the owner's open clients as a 'rowUpdated'
 * artifact message, which an open viewer answers by reloading.
 */

// Who wrote a version: the running tool call's session and agent.
export interface ArtifactActor {
  userId: number;
  // null for a write that no session made (scripts/seed-artifact.ts)
  sessionId: string | null;
  agentId: number | null;
}

export const viewOfArtifact = (row: ArtifactRow, summary: FrameSummary): ArtifactView => ({
  id: row.id,
  userId: row.userId,
  projectId: row.projectId,
  title: row.title,
  createdBySessionId: row.createdBySessionId,
  createdByAgentId: row.createdByAgentId,
  latestVersion: row.latestVersion,
  frameCount: summary.frameCount,
  kinds: summary.kinds,
  archivedAt: row.archivedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const viewOfMark = (row: ArtifactMark): ArtifactMarkView => ({
  id: row.id,
  artifactId: row.artifactId,
  frameId: row.frameId,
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

// The id and label of a frame, what a tool answers with.
export interface FrameName {
  id: string;
  label: string;
}

// An artifact written, the version it is at and the frames present at that version.
export interface ArtifactWritten {
  artifact: ArtifactView;
  version: number;
  frames: Array<FrameName>;
}

const nameOf = (frame: Pick<FrameState, 'id' | 'label'>): FrameName => ({
  id: frame.id,
  label: frame.label,
});

const FrameIdSchema = v.pipe(v.string(), v.uuid('Must be a frame id (a uuid)'));

const NewFrameEntries = {
  label: ArtifactFrameLabelSchema,
  kind: ArtifactKindSchema,
  content: ArtifactContentSchema,
  width: v.optional(ArtifactFrameWidthSchema),
};

const CreateSchema = v.object({
  title: ArtifactTitleSchema,
  frames: v.pipe(
    v.array(v.strictObject(NewFrameEntries)),
    v.minLength(1, 'Give at least one frame'),
    v.maxLength(ARTIFACT_FRAME_CALL_MAX),
  ),
});

// projectId null is no project; the project must be the user's own.
export const checkProject = async (userId: number, projectId: number | null): Promise<void> => {
  if (projectId === null) return;
  const project = await Project.findOne({ attributes: ['id'], where: { id: projectId, userId } });
  if (project === null) throw invalidField('projectId', 'No such project');
};

export interface NewFrameInput {
  label: string;
  kind: ArtifactKind;
  content: string;
  width?: number | undefined;
}

// Inserts a frame and its first revision, at `layout` and `position`, as a revision of `version`.
const insertFrame = async ({
  artifact,
  frame,
  layout,
  position,
  version,
  transaction,
}: {
  artifact: { id: string; userId: number };
  frame: NewFrameInput;
  layout: ArtifactFrameLayout;
  position: number;
  version: number;
  transaction: Transaction;
}): Promise<FrameState> => {
  const row = await ArtifactFrame.create(
    { artifactId: artifact.id, userId: artifact.userId, ...layout, position },
    { transaction },
  );
  await ArtifactFrameRevision.create(
    {
      frameId: row.id,
      version,
      artifactId: artifact.id,
      userId: artifact.userId,
      label: frame.label,
      kind: frame.kind,
      content: frame.content,
      removed: false,
    },
    { transaction },
  );
  return { id: row.id, label: frame.label, kind: frame.kind, ...layout, position };
};

/*
 * Makes an artifact with version 1 and its frames, laid out left to right at y 0 with FRAME_GAP
 * between (each at its own width or the default), and answers it. `projectId` null is none.
 * O(frames^2) time for the layout (at most 50 frames), O(content) memory.
 */
export const createArtifact = async (
  actor: ArtifactActor,
  input: {
    title: string;
    projectId: number | null;
    frames: ReadonlyArray<NewFrameInput>;
  },
): Promise<ArtifactResult<ArtifactWritten>> => {
  const parsed = parseInput(CreateSchema, input);
  if (!parsed.ok) return parsed;
  const { title, frames } = parsed.value;
  const result = await attempt(async () => {
    await checkProject(actor.userId, input.projectId);
    return sequelize.transaction(async (transaction) => {
      const artifact = await Artifact.create(
        {
          userId: actor.userId,
          projectId: input.projectId,
          title,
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
          sessionId: actor.sessionId,
          agentId: actor.agentId,
        },
        { transaction },
      );
      const placed: Array<FrameState> = [];
      for (const frame of frames) {
        const layout = placeNewFrame(
          placed,
          frame.width === undefined ? {} : { width: frame.width },
        );
        placed.push(
          await insertFrame({
            artifact,
            frame,
            layout,
            position: placed.length,
            version: 1,
            transaction,
          }),
        );
      }
      const summaries = await summariesAtLatest([artifact.id], transaction);
      return {
        artifact: viewOfArtifact(
          artifact,
          summaries.get(artifact.id) ?? { frameCount: 0, kinds: [] },
        ),
        version: 1,
        frames: placed.map(nameOf),
      };
    });
  });
  if (result.ok) publishArtifact(result.value.artifact);
  return result;
};

const atLeastOne = <T extends Record<string, unknown>>(
  keys: ReadonlyArray<keyof T>,
  message: string,
): v.CheckAction<T, string> =>
  v.check((entry: T) => keys.some((key) => entry[key] !== undefined), message);

const UpdateSchema = v.strictObject({
  title: v.optional(ArtifactTitleSchema),
  add: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          ...NewFrameEntries,
          x: v.optional(ArtifactPartialLayoutSchema.entries.x),
          y: v.optional(ArtifactPartialLayoutSchema.entries.y),
        }),
      ),
      v.maxLength(ARTIFACT_FRAME_CALL_MAX),
    ),
  ),
  update: v.optional(
    v.pipe(
      v.array(
        v.pipe(
          v.strictObject({
            frame: FrameIdSchema,
            label: v.optional(ArtifactFrameLabelSchema),
            content: v.optional(ArtifactContentSchema),
          }),
          atLeastOne(['label', 'content'], 'Give at least one of label, content'),
        ),
      ),
      v.maxLength(ARTIFACT_FRAME_CALL_MAX),
    ),
  ),
  remove: v.optional(v.pipe(v.array(FrameIdSchema), v.maxLength(ARTIFACT_FRAME_CALL_MAX))),
  move: v.optional(
    v.pipe(
      v.array(
        v.pipe(
          v.strictObject({ frame: FrameIdSchema, ...ArtifactPartialLayoutSchema.entries }),
          atLeastOne(['x', 'y', 'width'], 'Give at least one of x, y, width'),
        ),
      ),
      v.maxLength(ARTIFACT_FRAME_CALL_MAX),
    ),
  ),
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

// The content of a frame at a version: its newest revision's, which a label-only update repeats.
const contentOfFrame = async (
  frameId: string,
  version: number,
  transaction: Transaction,
): Promise<string> => {
  const revision = await ArtifactFrameRevision.findOne({
    attributes: ['content'],
    where: { frameId, version: { [Op.lte]: version } },
    order: [['version', 'DESC']],
    transaction,
  });
  if (revision?.content === undefined || revision.content === null) {
    throw noSuchFrame('That frame has no content at the latest version');
  }
  return revision.content;
};

/*
 * The agent's edits in one transaction, so a refusal anywhere leaves the artifact as it was. They
 * apply in the order remove, update, add, move, each list in order. A call that adds, updates or
 * removes makes exactly one new version (every frame it changes gets one revision of it); a new
 * title or a move alone makes none. An update names a frame by id and changes its label or content,
 * never its kind; a frame can be updated once per call, and a removed one is no longer there to
 * update or move. Removing the last frame is refused, judged after the adds, so removing
 * every frame and adding new ones in one call is allowed. Answers the artifact, its version and the frames present at it.
 * O(changes * frames) time.
 */
export const updateArtifact = async (
  actor: ArtifactActor,
  id: string,
  input: unknown,
): Promise<ArtifactResult<ArtifactWritten>> => {
  const parsed = parseInput(UpdateSchema, input);
  if (!parsed.ok) return parsed;
  const { title, add = [], update = [], remove = [], move = [] } = parsed.value;
  if (title === undefined && add.length + update.length + remove.length + move.length === 0) {
    return {
      ok: false,
      error: invalidField('', 'Give at least one of title, add, update, remove, move'),
    };
  }
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const artifact = await lockArtifact(actor.userId, id, transaction);
      const frameRows = await ArtifactFrame.findAll({
        attributes: ['position'],
        where: { artifactId: artifact.id },
        transaction,
      });
      const state = new Map<string, FrameState>(
        (await frameStatesAt(artifact.id, artifact.latestVersion, transaction)).map((frame) => [
          frame.id,
          frame,
        ]),
      );
      const makesVersion = add.length + update.length + remove.length > 0;
      const version = makesVersion ? artifact.latestVersion + 1 : artifact.latestVersion;
      const revised = new Set<string>();
      const present = (path: string, frameId: string): FrameState => {
        const frame = state.get(frameId);
        if (frame === undefined) {
          throw invalidField(path, 'No such frame at the latest version of this artifact');
        }
        return frame;
      };
      const writeRevision = async (
        frame: FrameState,
        fields: { label: string; kind: ArtifactKind | null; content: string | null },
      ): Promise<void> => {
        await ArtifactFrameRevision.create(
          {
            frameId: frame.id,
            version,
            artifactId: artifact.id,
            userId: actor.userId,
            ...fields,
            removed: fields.kind === null,
          },
          { transaction },
        );
        revised.add(frame.id);
      };

      if (makesVersion) {
        await ArtifactVersion.create(
          {
            artifactId: artifact.id,
            version,
            userId: actor.userId,
            sessionId: actor.sessionId,
            agentId: actor.agentId,
          },
          { transaction },
        );
      }

      for (const [index, frameId] of remove.entries()) {
        const frame = present(`remove.${index}`, frameId);
        await writeRevision(frame, { label: frame.label, kind: null, content: null });
        state.delete(frameId);
      }

      for (const [index, entry] of update.entries()) {
        const frame = present(`update.${index}.frame`, entry.frame);
        if (revised.has(frame.id)) {
          throw invalidField(`update.${index}.frame`, 'A frame can be updated once per call');
        }
        const label = entry.label ?? frame.label;
        await writeRevision(frame, {
          label,
          kind: frame.kind,
          content:
            entry.content ?? (await contentOfFrame(frame.id, artifact.latestVersion, transaction)),
        });
        state.set(frame.id, { ...frame, label });
      }

      let nextPosition = frameRows.reduce((last, row) => Math.max(last, row.position), -1) + 1;
      for (const entry of add) {
        const layout = placeNewFrame([...state.values()], {
          ...(entry.x === undefined ? {} : { x: entry.x }),
          ...(entry.y === undefined ? {} : { y: entry.y }),
          ...(entry.width === undefined ? {} : { width: entry.width }),
        });
        const added = await insertFrame({
          artifact,
          frame: entry,
          layout,
          position: nextPosition,
          version,
          transaction,
        });
        nextPosition += 1;
        revised.add(added.id);
        state.set(added.id, added);
      }

      if (remove.length > 0 && state.size === 0) {
        throw invalidField('remove', 'Removing the last frame is refused: an artifact keeps one');
      }

      for (const [index, entry] of move.entries()) {
        const frame = present(`move.${index}.frame`, entry.frame);
        const { frame: _frame, ...patch } = entry;
        const layout = patchFrameLayout(frame, patch);
        await ArtifactFrame.update(layout, {
          where: { id: frame.id, artifactId: artifact.id },
          transaction,
        });
        state.set(frame.id, { ...frame, ...layout });
      }

      const saved = await artifact.update(
        {
          latestVersion: version,
          ...(title === undefined ? {} : { title }),
          updatedAt: new Date(),
        },
        { transaction },
      );
      const summaries = await summariesAtLatest([saved.id], transaction);
      return {
        artifact: viewOfArtifact(saved, summaries.get(saved.id) ?? { frameCount: 0, kinds: [] }),
        version,
        frames: [...state.values()].toSorted((a, b) => a.position - b.position).map(nameOf),
      };
    }),
  );
  if (result.ok) publishArtifact(result.value.artifact);
  return result;
};

/*
 * The artifacts of the user that are not archived, newest edit first, without content. projectId (a
 * number, or null for none) narrows to that project; left out, every artifact.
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
    archivedAt: { [Op.is]: null },
    ...(projectId === undefined ? {} : { projectId }),
  };
  return attempt(async () => {
    const rows = await Artifact.findAll({
      where,
      order: [
        ['updatedAt', 'DESC'],
        ['id', 'ASC'],
      ],
    });
    const summaries = await summariesAtLatest(rows.map((row) => row.id));
    return rows.map((row) =>
      viewOfArtifact(row, summaries.get(row.id) ?? { frameCount: 0, kinds: [] }),
    );
  });
};

// One artifact as of `version`: the frames present then, its versions and its marks (all of them,
// or only the unsent ones), oldest first.
const detailOf = async (
  artifact: Artifact,
  requestedVersion: number | undefined,
  options: { unsentMarksOnly?: boolean },
  transaction?: Transaction,
): Promise<ArtifactDetailView> => {
  const version = requestedVersion ?? artifact.latestVersion;
  if (version > artifact.latestVersion) {
    throw invalidField('version', `This artifact has versions 1 to ${artifact.latestVersion}`);
  }
  const inTransaction = transaction === undefined ? {} : { transaction };
  const [frames, versions, marks, summaries] = await Promise.all([
    framesAt(artifact.id, version, transaction),
    ArtifactVersion.findAll({
      attributes: ['version', 'createdAt', 'sessionId', 'agentId'],
      where: { artifactId: artifact.id },
      order: [['version', 'ASC']],
      ...inTransaction,
    }),
    ArtifactMark.findAll({
      where: {
        artifactId: artifact.id,
        ...(options.unsentMarksOnly === true ? { sentAt: { [Op.is]: null } } : {}),
      },
      order: [['number', 'ASC']],
      ...inTransaction,
    }),
    summariesAtLatest([artifact.id], transaction),
  ]);
  return {
    ...viewOfArtifact(artifact, summaries.get(artifact.id) ?? { frameCount: 0, kinds: [] }),
    version,
    frames,
    versions: versions.map((row) => ({
      version: row.version,
      createdAt: row.createdAt,
      sessionId: row.sessionId,
      agentId: row.agentId,
    })),
    marks: marks.map(viewOfMark),
  };
};

/*
 * One artifact with the frames present at a version (the latest when `version` is left out), the
 * list of versions and its marks (all of them, or only those not yet sent when `unsentMarksOnly`),
 * oldest first. An archived artifact is read like any other. A version the artifact does not have
 * is an 'invalid' refusal naming it.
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
    return detailOf(artifact, parsed.value.version, options);
  });
};

// The list row inside a detail.
const viewOfDetail = (detail: ArtifactDetailView): ArtifactView => ({
  id: detail.id,
  userId: detail.userId,
  projectId: detail.projectId,
  title: detail.title,
  createdBySessionId: detail.createdBySessionId,
  createdByAgentId: detail.createdByAgentId,
  latestVersion: detail.latestVersion,
  frameCount: detail.frameCount,
  kinds: detail.kinds,
  archivedAt: detail.archivedAt,
  createdAt: detail.createdAt,
  updatedAt: detail.updatedAt,
});

/*
 * The owner's drag or resize of one frame: the fields in `body` change, the rest stay. It makes no
 * version; it raises the artifact's updatedAt and publishes the row. The frame must be one the
 * artifact has at its latest version. Answers the latest detail, as GET does.
 */
export const patchFrame = async (
  userId: number,
  artifactId: string,
  frameId: string,
  body: unknown,
): Promise<ArtifactResult<ArtifactDetailView>> => {
  const parsed = parseInput(ArtifactFramePatchSchema, body);
  if (!parsed.ok) return parsed;
  const patch: ArtifactFramePatch = parsed.value;
  const result = await attempt(async () =>
    sequelize.transaction(async (transaction) => {
      const artifact = await lockArtifact(userId, artifactId, transaction);
      checkFrameId(frameId);
      const frame = await ArtifactFrame.findOne({
        where: { id: frameId, artifactId: artifact.id },
        transaction,
      });
      if (
        frame === null ||
        !(await frameExistsAt(artifact.id, frame.id, artifact.latestVersion, transaction))
      ) {
        throw noSuchFrame();
      }
      await frame.update(patchFrameLayout(frame, patch), { transaction });
      const saved = await artifact.update({ updatedAt: new Date() }, { transaction });
      return detailOf(saved, undefined, {}, transaction);
    }),
  );
  if (result.ok) publishArtifact(viewOfDetail(result.value));
  return result;
};
