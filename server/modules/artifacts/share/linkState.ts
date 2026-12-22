import { Op } from 'sequelize';
import ArtifactMark from '../../../database/models/ArtifactMark';
import ArtifactMarkEdit from '../../../database/models/ArtifactMarkEdit';
import { OWNER_ACTOR } from '../markEditing';
import { sameJson } from '../markChange';
import type { ShareLinkState } from '../../../../shared/validation/ArtifactShare';
import type { ShareSnapshot, SnapshotMarks } from '../../../../hub-share/snapshot';
import { readSnapshot } from './snapshotFiles';

type MarksOnLink = Pick<ShareLinkState, 'missingMarks' | 'changedMarks' | 'marksUpTo'>;

const NOTHING_ON_LINK_YET: MarksOnLink = { missingMarks: [], changedMarks: [], marksUpTo: null };

const differsFromLink = (row: ArtifactMark, onLink: SnapshotMarks['items'][number]): boolean =>
  row.comment !== onLink.comment || !sameJson(row.shape, onLink.shape);

const outsideMarksChangedByOwner = async (
  shareId: string,
  version: number,
  publishedAt: Date | null,
): Promise<Array<number>> => {
  if (publishedAt === null) return [];
  const marks = await ArtifactMark.findAll({ where: { shareId, version } });
  const edits = await ArtifactMarkEdit.findAll({
    where: {
      markId: { [Op.in]: marks.map((mark) => mark.id) },
      actor: OWNER_ACTOR,
      applied: true,
      at: { [Op.gt]: publishedAt },
    },
  });
  const touched = new Set(edits.map((edit) => edit.markId));
  return marks.filter((mark) => touched.has(mark.id)).map((mark) => mark.number);
};

const marksBehind = async (
  share: { id: string; artifactId: string },
  snapshot: ShareSnapshot,
  publishedAt: Date | null,
): Promise<MarksOnLink> => {
  const framesOnLink = new Set(snapshot.frames.map((frame) => frame.frameId));
  const itemOfNumber = new Map(snapshot.marks.items.map((item) => [item.number, item] as const));
  const rows = await ArtifactMark.findAll({
    where: { artifactId: share.artifactId, version: snapshot.artifactVersion, source: 'owner' },
    order: [['number', 'ASC']],
  });
  const ownMarksOfFramesOnLink = rows.filter((row) => framesOnLink.has(row.frameId));
  const live = ownMarksOfFramesOnLink.filter((row) => row.deletedAt === null);
  const onLink = live.filter((row) => itemOfNumber.has(row.number));
  const newestOnLink = onLink.reduce<Date | null>(
    (newest, row) => (newest === null || row.createdAt > newest ? row.createdAt : newest),
    null,
  );
  const ownChanged = ownMarksOfFramesOnLink
    .filter((row) => {
      const item = itemOfNumber.get(row.number);
      if (item === undefined) return false;
      return row.deletedAt !== null || differsFromLink(row, item);
    })
    .map((row) => row.number);
  const outsideChanged = await outsideMarksChangedByOwner(
    share.id,
    snapshot.artifactVersion,
    publishedAt,
  );
  return {
    missingMarks: live.filter((row) => !itemOfNumber.has(row.number)).map((row) => row.number),
    changedMarks: [...ownChanged, ...outsideChanged],
    marksUpTo: newestOnLink,
  };
};

export const linkStateOf = async (share: {
  id: string;
  linkId: string;
  artifactId: string;
  marks: string;
  status: string;
}): Promise<ShareLinkState | null> => {
  if (share.status !== 'active') return null;
  const snapshot = await readSnapshot(share.linkId);
  if (snapshot === null) return null;
  const publishedAt =
    snapshot.publishedAt === null || snapshot.publishedAt === undefined
      ? null
      : new Date(snapshot.publishedAt);
  if (share.marks === 'hidden') {
    return { predatesMarks: false, ...NOTHING_ON_LINK_YET, publishedAt };
  }
  if (snapshot.frames.some((frame) => frame.frameId === null)) {
    return { predatesMarks: true, ...NOTHING_ON_LINK_YET, publishedAt };
  }
  return {
    predatesMarks: false,
    ...(await marksBehind(share, snapshot, publishedAt)),
    publishedAt,
  };
};
