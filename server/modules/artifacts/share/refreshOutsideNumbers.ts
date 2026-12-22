import type ArtifactShare from '../../../database/models/ArtifactShare';
import { outsideNumbersOf } from './freeze';
import { readSnapshot, writeSnapshot } from './snapshotFiles';

const sameNumbers = (first: Record<string, number>, second: Record<string, number>): boolean => {
  const firstKeys = Object.keys(first);
  return (
    firstKeys.length === Object.keys(second).length &&
    firstKeys.every((key) => first[key] === second[key])
  );
};

export const refreshOutsideNumbers = async (share: ArtifactShare): Promise<void> => {
  const published = await readSnapshot(share.linkId);
  if (published === null) return;
  const outsideNumbers = await outsideNumbersOf(share.linkId);
  if (sameNumbers(published.marks.outsideNumbers ?? {}, outsideNumbers)) return;
  await writeSnapshot({ ...published, marks: { ...published.marks, outsideNumbers } });
};
