import type { DoorReason } from '../../../shared/validation/DoorVerdict';
import { entryDrivenBy, entryTouchedBy } from './featureMap';
import type { FeatureEntry } from './featureMap';
import type { CategoryMapping } from './manifest';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';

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

export const gatesOnFrontEndProof = (mappings: Record<string, CategoryMapping>): boolean =>
  mappings[FEATURE_MAP_CATEGORY]?.kind === 'check';
