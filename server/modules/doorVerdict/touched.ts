import type { DriveProof, TouchedEntry } from '../../../shared/validation/DoorVerdict';
import { changedPaths } from './decide';
import type { ChangedFile, MapFacts } from './decide';
import { entryProofs, isProofDrive } from './frontEndProof';

/*
 * The feature-map entries a pull request touches, for display: what the verdict shows beside the
 * drives. It decides nothing (decide.ts does); it reads the same facts the same way, so an entry
 * with an empty `drivenBy` is exactly one the verdict names undriven. Only finished scripted drives count.
 */
export const touchedEntries = (
  map: MapFacts,
  files: ReadonlyArray<ChangedFile>,
  drives: ReadonlyArray<DriveProof>,
): Array<TouchedEntry> => {
  if (map.kind !== 'ok') return [];
  const finished = drives.filter(isProofDrive);
  return entryProofs(map.entries, changedPaths(files), finished).map(
    ({ id, title, files: touching, drivenBy }) => ({
      id,
      title,
      fileCount: touching.length,
      drivenBy,
    }),
  );
};
