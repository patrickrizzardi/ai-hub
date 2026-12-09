import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import ArtifactFrame from '../../database/models/ArtifactFrame';
import ArtifactFrameRevision from '../../database/models/ArtifactFrameRevision';
import { FRAME_WIDTH_DEFAULT } from '../../../shared/validation/Artifact';
import type { ArtifactKind, ArtifactFrameView } from '../../../shared/validation/Artifact';
import type { RepoLink } from './repoFrames';

/*
 * The reads of an artifact's frames at a version (shared/validation/Artifact.ts): frame F at
 * version N is F's newest revision with version <= N, and F is absent at N when it has none or that
 * revision is a removal. The writes are in artifacts.ts, inside its transactions.
 */

// What a new frame's layout column holds: the page width the side-by-side view draws the frame at.
export const NEW_FRAME_LAYOUT = { width: FRAME_WIDTH_DEFAULT } as const;

const optionsOf = (transaction: Transaction | undefined): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

export type StoredFrame = Omit<ArtifactFrameView, 'repo'> & { repoLink: RepoLink | null };

interface RepoColumns {
  kind: ArtifactKind;
  repoProjectId: string | null;
  repoPath: string | null;
  repoRef: string | null;
}

type FrameRow = Omit<ArtifactFrameView, 'repo'> & RepoColumns;

const withRepoLink = <Row extends RepoColumns>({
  repoProjectId,
  repoPath,
  repoRef,
  ...frame
}: Row): Omit<Row, 'repoProjectId' | 'repoPath' | 'repoRef'> & { repoLink: RepoLink | null } => ({
  ...frame,
  repoLink:
    frame.kind === 'repo' && repoPath !== null
      ? {
          projectId: repoProjectId === null ? null : Number(repoProjectId),
          path: repoPath,
          ref: repoRef,
        }
      : null,
});

// The newest revision of the frame at or before a version, joined to the frame row `f`.
const newestRevision = (versionBind: string): string =>
  `JOIN LATERAL (
     SELECT "label", "kind", "content", "removed", "repoProjectId", "repoPath", "repoRef" FROM "artifactFrameRevisions"
      WHERE "frameId" = f."id" AND "version" <= ${versionBind}
      ORDER BY "version" DESC LIMIT 1) r ON NOT r."removed"`;

/*
 * The frames present at `version`, in tab order, with that version's label, kind and content.
 * O(frames * log revisions) time with one index lookup per frame; O(frames
 * content) memory.
 */
export const framesAt = async (
  artifactId: string,
  version: number,
  transaction?: Transaction,
): Promise<Array<StoredFrame>> =>
  (
    await sequelize.query<FrameRow>(
      `SELECT f."id", r."label", r."kind", r."content", f."width", f."position",
              r."repoProjectId", r."repoPath", r."repoRef"
         FROM "artifactFrames" f ${newestRevision('$2')}
        WHERE f."artifactId" = $1 ORDER BY f."position"`,
      { bind: [artifactId, version], type: QueryTypes.SELECT, ...optionsOf(transaction) },
    )
  ).map(withRepoLink);

// A frame present at a version without its content: what a write needs to know about it.
export type FrameState = Omit<StoredFrame, 'content'>;

// The frames present at `version` without content, in tab order. O(frames * log revisions) time.
export const frameStatesAt = async (
  artifactId: string,
  version: number,
  transaction?: Transaction,
): Promise<Array<FrameState>> =>
  (
    await sequelize.query<Omit<FrameRow, 'content'>>(
      `SELECT f."id", r."label", r."kind", f."width", f."position",
              r."repoProjectId", r."repoPath", r."repoRef"
         FROM "artifactFrames" f ${newestRevision('$2')}
        WHERE f."artifactId" = $1 ORDER BY f."position"`,
      { bind: [artifactId, version], type: QueryTypes.SELECT, ...optionsOf(transaction) },
    )
  ).map(withRepoLink);

// What the list shows of an artifact: how many frames are present at its latest version, and the
// distinct kinds among them, sorted.
export interface FrameSummary {
  frameCount: number;
  kinds: Array<ArtifactKind>;
}

/*
 * The frame summary of each artifact (id -> summary) at its own latest version; an artifact with
 * no frame present has count 0 and no kinds. One query for all of them, content not read.
 */
export const summariesAtLatest = async (
  artifactIds: ReadonlyArray<string>,
  transaction?: Transaction,
): Promise<Map<string, FrameSummary>> => {
  const summaries = new Map<string, FrameSummary>(
    artifactIds.map((id) => [id, { frameCount: 0, kinds: [] }]),
  );
  if (artifactIds.length === 0) return summaries;
  const rows = await sequelize.query<{ artifactId: string; kind: ArtifactKind }>(
    `SELECT f."artifactId", r."kind"
       FROM "artifacts" a
       JOIN "artifactFrames" f ON f."artifactId" = a."id"
       JOIN LATERAL (
         SELECT "kind", "removed" FROM "artifactFrameRevisions"
          WHERE "frameId" = f."id" AND "version" <= a."latestVersion"
          ORDER BY "version" DESC LIMIT 1) r ON NOT r."removed"
      WHERE a."id" = ANY($1::uuid[])`,
    { bind: [artifactIds], type: QueryTypes.SELECT, ...optionsOf(transaction) },
  );
  for (const { artifactId, kind } of rows) {
    const summary = summaries.get(artifactId);
    if (summary === undefined) continue;
    summary.frameCount += 1;
    if (!summary.kinds.includes(kind)) summary.kinds.push(kind);
  }
  for (const summary of summaries.values()) summary.kinds.sort();
  return summaries;
};

// Whether the frame is present at the version, and so a mark may be drawn on it there.
export const frameExistsAt = async (
  artifactId: string,
  frameId: string,
  version: number,
  transaction?: Transaction,
): Promise<boolean> => {
  const rows = await sequelize.query<{ frameId: string }>(
    `SELECT f."id" AS "frameId" FROM "artifactFrames" f ${newestRevision('$3')}
      WHERE f."artifactId" = $1 AND f."id" = $2`,
    { bind: [artifactId, frameId, version], type: QueryTypes.SELECT, ...optionsOf(transaction) },
  );
  return rows.length > 0;
};

/*
 * A frame's name as the owner's marks saw it: its label in the newest revision at or before a
 * version, and its place in the tab order. A frame the artifact has no row for is unknown.
 */
export interface FrameNames {
  // the frame's order from 0; Infinity for an unknown frame, so it sorts last
  positionOf: (frameId: string) => number;
  // the label at `version`, or the frame's earliest label when it had none yet; null when unknown
  labelAt: (frameId: string, version: number) => string | null;
}

/*
 * The names of every frame of the artifact, ever present. Reads labels only, never content: O(frames
 * + revisions) time and memory.
 */
export const frameNamesOf = async (
  artifactId: string,
  transaction?: Transaction,
): Promise<FrameNames> => {
  const [frames, revisions] = await Promise.all([
    ArtifactFrame.findAll({
      attributes: ['id', 'position'],
      where: { artifactId },
      ...optionsOf(transaction),
    }),
    ArtifactFrameRevision.findAll({
      attributes: ['frameId', 'version', 'label'],
      where: { artifactId },
      order: [['version', 'ASC']],
      ...optionsOf(transaction),
    }),
  ]);
  const positions = new Map(frames.map((frame) => [frame.id, frame.position]));
  const labels = new Map<string, Array<{ version: number; label: string }>>();
  for (const { frameId, version, label } of revisions) {
    labels.set(frameId, [...(labels.get(frameId) ?? []), { version, label }]);
  }
  return {
    positionOf: (frameId) => positions.get(frameId) ?? Number.POSITIVE_INFINITY,
    labelAt: (frameId, version) => {
      const history = labels.get(frameId);
      if (history === undefined || history[0] === undefined) return null;
      const known = history.filter((entry) => entry.version <= version).at(-1);
      return (known ?? history[0]).label;
    },
  };
};
