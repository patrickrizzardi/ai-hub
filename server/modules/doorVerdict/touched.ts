import type { DriveProof, TouchedEntry } from '../../../shared/validation/DoorVerdict';
import { changedPaths } from './decide';
import type { ChangedFile, MapFacts } from './decide';
import { entryDrivenBy, entryTouchedBy } from './featureMap';

/*
 * The feature-map entries a pull request touches, for display: what the verdict shows beside the
 * drives. It decides nothing (decide.ts does); it reads the same facts the same way, so an entry
 * with an empty `drivenBy` is exactly one the verdict names undriven. Only finished drives count.
 */
export const touchedEntries = (
  map: MapFacts,
  files: ReadonlyArray<ChangedFile>,
  drives: ReadonlyArray<DriveProof>,
): Array<TouchedEntry> => {
  if (map.kind !== 'ok') return [];
  const paths = [...new Set(changedPaths(files))];
  const finished = drives.filter((drive) => drive.status === 'finished');
  return map.entries.flatMap((entry) => {
    const fileCount = paths.filter((path) => entryTouchedBy(entry, path)).length;
    if (fileCount === 0) return [];
    return [
      {
        id: entry.id,
        title: entry.title,
        fileCount,
        drivenBy: finished
          .filter((drive) =>
            entryDrivenBy(
              entry,
              drive.routes.map(({ route }) => route),
            ),
          )
          .map((drive) => drive.id),
      },
    ];
  });
};
