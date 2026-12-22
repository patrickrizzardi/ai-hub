import ArtifactMark from '../../../database/models/ArtifactMark';
import type { ShareLinkState } from '../../../../shared/validation/ArtifactShare';
import type { ShareSnapshot } from '../../../../hub-share/snapshot';
import { readSnapshot } from './snapshotFiles';

const NOTHING_ON_LINK_YET: Pick<ShareLinkState, 'missingMarks' | 'marksUpTo'> = {
  missingMarks: [],
  marksUpTo: null,
};

const marksBehind = async (
  artifactId: string,
  snapshot: ShareSnapshot,
): Promise<Pick<ShareLinkState, 'missingMarks' | 'marksUpTo'>> => {
  const framesOnLink = new Set(snapshot.frames.map((frame) => frame.frameId));
  const numbersOnLink = new Set(snapshot.marks.items.map((mark) => mark.number));
  const rows = await ArtifactMark.findAll({
    where: { artifactId, version: snapshot.artifactVersion, source: 'owner' },
    order: [['number', 'ASC']],
  });
  const ownMarksOfFramesOnLink = rows.filter((row) => framesOnLink.has(row.frameId));
  const onLink = ownMarksOfFramesOnLink.filter((row) => numbersOnLink.has(row.number));
  const newestOnLink = onLink.reduce<Date | null>(
    (newest, row) => (newest === null || row.createdAt > newest ? row.createdAt : newest),
    null,
  );
  return {
    missingMarks: ownMarksOfFramesOnLink
      .filter((row) => !numbersOnLink.has(row.number))
      .map((row) => row.number),
    marksUpTo: newestOnLink,
  };
};

export const linkStateOf = async (share: {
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
    ...(await marksBehind(share.artifactId, snapshot)),
    publishedAt,
  };
};
