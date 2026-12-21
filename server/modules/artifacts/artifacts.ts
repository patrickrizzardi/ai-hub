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
  ArtifactEditListSchema,
  ArtifactFrameLabelSchema,
  ArtifactListQuerySchema,
  ArtifactReadQuerySchema,
  ArtifactTitleSchema,
  RepoLinkInputSchema,
  TextFrameKindSchema,
  isHubFrameKind,
  repoFrameKind,
} from '../../../shared/validation/Artifact';
import type {
  ArtifactDetailView,
  ArtifactKind,
  ArtifactFrameView,
  ArtifactMarkView,
  FrameKind,
  ArtifactView,
  RepoLinkInput,
} from '../../../shared/validation/Artifact';
import { publishRowUpdated } from '../library/rowUpdated';
import {
  attempt,
  checkArtifactId,
  invalidField,
  noSuchArtifact,
  noSuchFrame,
  parseInput,
} from './errors';
import type { ArtifactResult } from './errors';
import { applyFrameEdits } from './edits';
import { proofOf } from './proof/read';
import { NEW_FRAME_LAYOUT, framesAt, frameStatesAt, summariesAtLatest } from './frames';
import type { FrameState, FrameSummary, StoredFrame } from './frames';
import { NOT_SHARED, sharingOfArtifacts } from './sharing';
import type { SharingSummary } from './sharing';
import { readRepoLink } from './repoFrames';
import type { RepoLink } from './repoFrames';
import { republishAfterSave } from './share/shares';
import type { ShareNote } from './share/shares';

/*
 * A user's artifacts (shared/validation/Artifact.ts): create, update (a new version), read and
 * list. Every function takes the user and filters on it, so an artifact of
 * someone else is a 'notFound', the same as one that does not exist, and every function answers an
 * ArtifactResult (errors.ts): nothing is thrown past this module. Input is validated where it
 * enters, with an issue naming the field: the title, each frame's label, kind and content (at most
 * 2 MB).
 *
 * An artifact is a set of labelled frames, shown to the owner as tabs or side by side. A version is the state of every frame: an update that adds,
 * edits or removes a frame inserts version latestVersion + 1 and, for each frame that changed, one
 * revision of it (frames.ts says how a frame at a version is read). A new title makes no version. Every write locks the artifact's row, so two updates at once get two
 * versions and a version is never overwritten.
 *
 * Who writes is `actor`: the session and agent of the tool call, kept on the artifact (its maker)
 * and on each version. Any agent of the user may update any artifact of the user. Every create,
 * and update publishes the fresh row to the owner's open clients as a 'rowUpdated'
 * artifact message, which an open viewer answers by reloading.
 */

// Who wrote a version: the running tool call's session and agent.
export interface ArtifactActor {
  userId: number;
  // null for a write that no session made (scripts/seed-artifact.ts)
  sessionId: string | null;
  agentId: number | null;
}

export const viewOfArtifact = (
  row: ArtifactRow,
  summary: FrameSummary,
  sharing: SharingSummary,
): ArtifactView => ({
  id: row.id,
  userId: row.userId,
  projectId: row.projectId,
  title: row.title,
  createdBySessionId: row.createdBySessionId,
  createdByAgentId: row.createdByAgentId,
  latestVersion: row.latestVersion,
  frameCount: summary.frameCount,
  kinds: summary.kinds,
  sharing: sharing.sharing,
  sharedWith: sharing.sharedWith,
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

export const publishArtifact = (view: ArtifactView): void => {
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
  shares: Array<ShareNote>;
}

const nameOf = (frame: Pick<FrameState, 'id' | 'label'>): FrameName => ({
  id: frame.id,
  label: frame.label,
});

const FrameIdSchema = v.pipe(v.string(), v.uuid('Must be a frame id (a uuid)'));

const NewFrameSchema = v.variant('kind', [
  v.strictObject({
    label: ArtifactFrameLabelSchema,
    kind: TextFrameKindSchema,
    content: ArtifactContentSchema,
  }),
  v.strictObject({
    label: ArtifactFrameLabelSchema,
    kind: v.literal(repoFrameKind),
    repo: RepoLinkInputSchema,
  }),
]);

type NewFrame = v.InferOutput<typeof NewFrameSchema>;

const CreateSchema = v.object({
  title: ArtifactTitleSchema,
  frames: v.pipe(
    v.array(NewFrameSchema),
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
  content?: string | undefined;
  repo?: { projectId: number; path: string; ref?: string | null | undefined } | undefined;
}

export interface HubFrameInput {
  label: string;
  kind: FrameKind;
  content: string;
  repoLink?: RepoLink | null;
}

const linkOf = ({ projectId, path, ref }: RepoLinkInput): RepoLink => ({
  projectId,
  path,
  ref: ref ?? null,
});

const checkedLink = async (userId: number, path: string, link: RepoLink): Promise<RepoLink> => {
  const { repo } = await readRepoLink(userId, link);
  if (repo.problem !== null) throw invalidField(path, repo.problem);
  return link;
};

const frameToInsert = async (
  userId: number,
  path: string,
  frame: NewFrame,
): Promise<HubFrameInput> => {
  if (frame.kind === repoFrameKind) {
    const repoLink = await checkedLink(userId, `${path}.repo`, linkOf(frame.repo));
    return { label: frame.label, kind: frame.kind, content: '', repoLink };
  }
  return frame;
};

// Inserts a frame and its first revision, at `position`, as a revision of `version`.
const insertFrame = async ({
  artifact,
  frame,
  position,
  version,
  transaction,
}: {
  artifact: { id: string; userId: number };
  frame: HubFrameInput;
  position: number;
  version: number;
  transaction: Transaction;
}): Promise<FrameState> => {
  const row = await ArtifactFrame.create(
    { artifactId: artifact.id, userId: artifact.userId, ...NEW_FRAME_LAYOUT, position },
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
      repoProjectId: frame.repoLink?.projectId ?? null,
      repoPath: frame.repoLink?.path ?? null,
      repoRef: frame.repoLink?.ref ?? null,
    },
    { transaction },
  );
  return {
    id: row.id,
    label: frame.label,
    kind: frame.kind,
    width: NEW_FRAME_LAYOUT.width,
    position,
    repoLink: frame.repoLink ?? null,
  };
};

export const insertArtifact = async (
  actor: ArtifactActor,
  input: { title: string; projectId: number | null; frames: ReadonlyArray<HubFrameInput> },
  transaction: Transaction,
): Promise<ArtifactWritten> => {
  const artifact = await Artifact.create(
    {
      userId: actor.userId,
      projectId: input.projectId,
      title: input.title,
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
  for (const frame of input.frames) {
    placed.push(
      await insertFrame({ artifact, frame, position: placed.length, version: 1, transaction }),
    );
  }
  const summaries = await summariesAtLatest([artifact.id], transaction);
  return {
    artifact: viewOfArtifact(
      artifact,
      summaries.get(artifact.id) ?? { frameCount: 0, kinds: [] },
      NOT_SHARED,
    ),
    version: 1,
    frames: placed.map(nameOf),
    shares: [],
  };
};

/*
 * Makes an artifact with version 1 and its frames, in the order given, and answers it. `projectId`
 * null is none. O(frames) time, O(content) memory.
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
    const toInsert = await Promise.all(
      frames.map(async (frame, index) => frameToInsert(actor.userId, `frames.${index}`, frame)),
    );
    return sequelize.transaction(async (transaction) =>
      insertArtifact(actor, { title, projectId: input.projectId, frames: toInsert }, transaction),
    );
  });
  if (result.ok) publishArtifact(result.value.artifact);
  return result;
};

const atLeastOne = <T extends Record<string, unknown>>(
  keys: ReadonlyArray<keyof T>,
  message: string,
): v.CheckAction<T, string> =>
  v.check((entry: T) => keys.some((key) => entry[key] !== undefined), message);

const RepoLinkPatchSchema = v.pipe(
  v.partial(RepoLinkInputSchema),
  atLeastOne(['projectId', 'path', 'ref'], 'Give at least one of projectId, path, ref'),
);

type RepoLinkPatch = v.InferOutput<typeof RepoLinkPatchSchema>;

const UpdateSchema = v.strictObject({
  title: v.optional(ArtifactTitleSchema),
  add: v.optional(v.pipe(v.array(NewFrameSchema), v.maxLength(ARTIFACT_FRAME_CALL_MAX))),
  update: v.optional(
    v.pipe(
      v.array(
        v.pipe(
          v.strictObject({
            frame: FrameIdSchema,
            label: v.optional(ArtifactFrameLabelSchema),
            content: v.optional(ArtifactContentSchema),
            edits: v.optional(ArtifactEditListSchema),
            repo: v.optional(RepoLinkPatchSchema),
          }),
          atLeastOne(
            ['label', 'content', 'edits', 'repo'],
            'Give at least one of label, content, edits, repo',
          ),
          v.forward(
            v.check(
              (entry) => entry.content === undefined || entry.edits === undefined,
              'Give content or edits, not both',
            ),
            ['edits'],
          ),
        ),
      ),
      v.maxLength(ARTIFACT_FRAME_CALL_MAX),
    ),
  ),
  remove: v.optional(v.pipe(v.array(FrameIdSchema), v.maxLength(ARTIFACT_FRAME_CALL_MAX))),
});

type AgentFrameState = FrameState & { kind: ArtifactKind };

const agentFrameOnly = (path: string, frame: FrameState): AgentFrameState => {
  if (isHubFrameKind(frame.kind)) {
    throw invalidField(
      path,
      `A ${frame.kind} frame is recorded by the hub and cannot be changed or removed by an agent`,
    );
  }
  return { ...frame, kind: frame.kind };
};

const repointed = async (
  userId: number,
  path: string,
  frame: AgentFrameState,
  entry: {
    content?: string | undefined;
    edits?: unknown;
    repo?: RepoLinkPatch | undefined;
  },
): Promise<RepoLink> => {
  if (frame.kind !== repoFrameKind || frame.repoLink === null) {
    throw invalidField(
      `${path}.repo`,
      `Frame ${frame.id} (${JSON.stringify(frame.label)}) is not a repo frame, so it has no repo link to change`,
    );
  }
  if (entry.content !== undefined || entry.edits !== undefined) {
    throw invalidField(
      `${path}.${entry.content === undefined ? 'edits' : 'content'}`,
      `Frame ${frame.id} (${JSON.stringify(frame.label)}) is a repo frame with no content of its own: it shows the file, so change its repo link instead`,
    );
  }
  if (entry.repo === undefined) return frame.repoLink;
  const { projectId, path: filePath, ref } = entry.repo;
  return checkedLink(userId, `${path}.repo`, {
    projectId: projectId ?? frame.repoLink.projectId,
    path: filePath ?? frame.repoLink.path,
    ref: ref === undefined ? frame.repoLink.ref : ref,
  });
};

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

type FrameUpdate = NonNullable<v.InferOutput<typeof UpdateSchema>['update']>[number];

const updatedFields = async (
  where: { userId: number; path: string; transaction: Transaction },
  {
    frame,
    entry,
    latestVersion,
  }: { frame: AgentFrameState; entry: FrameUpdate; latestVersion: number },
): Promise<{ content: string; repoLink: RepoLink | null }> => {
  if (frame.kind === repoFrameKind || entry.repo !== undefined) {
    return {
      content: '',
      repoLink: await repointed(where.userId, where.path, frame, entry),
    };
  }
  if (entry.content !== undefined) return { content: entry.content, repoLink: null };
  const current = await contentOfFrame(frame.id, latestVersion, where.transaction);
  if (entry.edits === undefined) return { content: current, repoLink: null };
  const edited = applyFrameEdits(frame.id, current, entry.edits, `${where.path}.edits`);
  if (!edited.ok) throw edited.error;
  return { content: edited.value, repoLink: null };
};

/*
 * The agent's edits in one transaction, so a refusal anywhere leaves the artifact as it was. They
 * apply in the order remove, update, add, each list in order. A call that adds, updates or
 * removes makes exactly one new version (every frame it changes gets one revision of it); a new
 * title alone makes none. An update names a frame by id and changes its label, its content or
 * (`edits`, applied by edits.ts to the content at the latest version, read under the artifact's
 * row lock so a concurrent update is not lost) parts of its content, never its kind; a frame can be updated once per call, and a removed one is no longer there to
 * update. Removing the last frame is refused, judged after the adds, so removing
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
  const { title, add = [], update = [], remove = [] } = parsed.value;
  if (title === undefined && add.length + update.length + remove.length === 0) {
    return {
      ok: false,
      error: invalidField('', 'Give at least one of title, add, update, remove'),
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
        fields: {
          label: string;
          kind: ArtifactKind | null;
          content: string | null;
          repoLink?: RepoLink | null;
        },
      ): Promise<void> => {
        const { repoLink, ...revision } = fields;
        await ArtifactFrameRevision.create(
          {
            frameId: frame.id,
            version,
            artifactId: artifact.id,
            userId: actor.userId,
            ...revision,
            repoProjectId: repoLink?.projectId ?? null,
            repoPath: repoLink?.path ?? null,
            repoRef: repoLink?.ref ?? null,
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
        const frame = agentFrameOnly(`remove.${index}`, present(`remove.${index}`, frameId));
        await writeRevision(frame, { label: frame.label, kind: null, content: null });
        state.delete(frameId);
      }

      for (const [index, entry] of update.entries()) {
        const frame = agentFrameOnly(
          `update.${index}.frame`,
          present(`update.${index}.frame`, entry.frame),
        );
        if (revised.has(frame.id)) {
          throw invalidField(`update.${index}.frame`, 'A frame can be updated once per call');
        }
        const label = entry.label ?? frame.label;
        const fields = await updatedFields(
          { userId: actor.userId, path: `update.${index}`, transaction },
          { frame, entry, latestVersion: artifact.latestVersion },
        );
        await writeRevision(frame, { label, kind: frame.kind, ...fields });
        state.set(frame.id, { ...frame, label, repoLink: fields.repoLink });
      }

      let nextPosition = frameRows.reduce((last, row) => Math.max(last, row.position), -1) + 1;
      for (const [index, entry] of add.entries()) {
        const added = await insertFrame({
          artifact,
          frame: await frameToInsert(actor.userId, `add.${index}`, entry),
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

      const saved = await artifact.update(
        {
          latestVersion: version,
          ...(title === undefined ? {} : { title }),
          updatedAt: new Date(),
        },
        { transaction },
      );
      const summaries = await summariesAtLatest([saved.id], transaction);
      const sharings = await sharingOfArtifacts([saved.id], transaction);
      return {
        artifact: viewOfArtifact(
          saved,
          summaries.get(saved.id) ?? { frameCount: 0, kinds: [] },
          sharings.get(saved.id) ?? NOT_SHARED,
        ),
        version,
        frames: [...state.values()].toSorted((a, b) => a.position - b.position).map(nameOf),
        shares: [],
      };
    }),
  );
  if (!result.ok) return result;
  publishArtifact(result.value.artifact);
  return {
    ok: true,
    value: { ...result.value, shares: await republishAfterSave(actor.userId, id) },
  };
};

// The views of artifact rows: their frame counts and kinds in one query, their sharing in another.
const viewsOf = async (rows: Array<Artifact>): Promise<Array<ArtifactView>> => {
  const ids = rows.map((row) => row.id);
  const [summaries, sharings] = await Promise.all([
    summariesAtLatest(ids),
    sharingOfArtifacts(ids),
  ]);
  return rows.map((row) =>
    viewOfArtifact(
      row,
      summaries.get(row.id) ?? { frameCount: 0, kinds: [] },
      sharings.get(row.id) ?? NOT_SHARED,
    ),
  );
};

const NEWEST_EDIT_FIRST: Array<[string, string]> = [
  ['updatedAt', 'DESC'],
  ['id', 'ASC'],
];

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
  return attempt(async () => viewsOf(await Artifact.findAll({ where, order: NEWEST_EDIT_FIRST })));
};

/*
 * The artifacts of the user that are not archived and were made by one of `sessionIds`, in the
 * shape and order of listArtifacts. The caller passes the sessions it resolved as the user's own;
 * the user filter still applies to every row.
 */
export const listArtifactsMadeBy = async (
  userId: number,
  sessionIds: ReadonlyArray<string>,
): Promise<ArtifactResult<Array<ArtifactView>>> => {
  if (sessionIds.length === 0) return { ok: true, value: [] };
  return attempt(async () =>
    viewsOf(
      await Artifact.findAll({
        where: {
          userId,
          archivedAt: { [Op.is]: null },
          createdBySessionId: { [Op.in]: [...sessionIds] },
        },
        order: NEWEST_EDIT_FIRST,
      }),
    ),
  );
};

const viewOfFrame = async (userId: number, stored: StoredFrame): Promise<ArtifactFrameView> => {
  const { repoLink, ...frame } = stored;
  if (repoLink === null) return { ...frame, repo: null };
  const file = await readRepoLink(userId, repoLink);
  return { ...frame, content: file.content, repo: file.repo };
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
  const [frames, versions, marks, summaries, sharings, proof] = await Promise.all([
    framesAt(artifact.id, version, transaction).then(async (stored) =>
      Promise.all(stored.map(async (frame) => viewOfFrame(artifact.userId, frame))),
    ),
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
    sharingOfArtifacts([artifact.id], transaction),
    proofOf(artifact.id, transaction),
  ]);
  return {
    ...viewOfArtifact(
      artifact,
      summaries.get(artifact.id) ?? { frameCount: 0, kinds: [] },
      sharings.get(artifact.id) ?? NOT_SHARED,
    ),
    version,
    frames,
    versions: versions.map((row) => ({
      version: row.version,
      createdAt: row.createdAt,
      sessionId: row.sessionId,
      agentId: row.agentId,
    })),
    marks: marks.map(viewOfMark),
    proof,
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
