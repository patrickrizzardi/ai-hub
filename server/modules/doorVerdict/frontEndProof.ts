import type { DoorReason, DriveProof } from '../../../shared/validation/DoorVerdict';
import { entryDrivenBy, entryTouchedBy } from './featureMap';
import type { FeatureEntry } from './featureMap';
import type { CategoryMapping } from './manifest';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';

export const isProofDrive = (drive: Pick<DriveProof, 'status' | 'kind'>): boolean =>
  drive.status === 'finished' && drive.kind === 'script';

export const undrivenEntryReasons = (
  entries: ReadonlyArray<FeatureEntry>,
  paths: ReadonlyArray<string>,
  visitedRoutes: ReadonlyArray<string>,
): Array<DoorReason> =>
  entries.flatMap((entry) => {
    const touching = [...new Set(paths.filter((path) => entryTouchedBy(entry, path)))];
    if (touching.length === 0 || entryDrivenBy(entry, visitedRoutes)) return [];
    return [
      {
        kind: 'undrivenEntry',
        text: `Feature ${entry.id} (${entry.title}) was not driven at this commit; undriven paths: ${touching.join(', ')}`,
        subjects: [entry.id, ...touching],
      },
    ];
  });

export interface ProofEntry {
  id: string;
  title: string;
  routes: Array<string>;
  files: Array<string>;
  drivenBy: Array<string>;
}

export const entryProofs = (
  entries: ReadonlyArray<FeatureEntry>,
  paths: ReadonlyArray<string>,
  finishedDrives: ReadonlyArray<{ id: string; routes: ReadonlyArray<{ route: string }> }>,
): Array<ProofEntry> =>
  entries.flatMap((entry) => {
    const files = [...new Set(paths.filter((path) => entryTouchedBy(entry, path)))];
    if (files.length === 0) return [];
    return [
      {
        id: entry.id,
        title: entry.title,
        routes: entry.routes,
        files,
        drivenBy: finishedDrives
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

export const gatesOnFrontEndProof = (mappings: Record<string, CategoryMapping>): boolean =>
  mappings[FEATURE_MAP_CATEGORY]?.kind === 'check';
