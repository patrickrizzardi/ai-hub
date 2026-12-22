import type { DoorReason, DriveProof } from '../../../shared/validation/DoorVerdict';
import { entryDrivenBy, entryOwns, entryTouchedBy } from './featureMap';
import type { FeatureEntry } from './featureMap';
import type { CategoryMapping } from './manifest';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';

export const isProofDrive = (drive: Pick<DriveProof, 'status' | 'kind'>): boolean =>
  drive.status === 'finished' && drive.kind === 'script';

interface TouchedEntry {
  entry: FeatureEntry;
  files: Array<string>;
}

interface RequiredEntry extends TouchedEntry {
  anyOf: Array<string> | null;
}

const touchedEntries = (
  entries: ReadonlyArray<FeatureEntry>,
  paths: ReadonlyArray<string>,
): Array<TouchedEntry> =>
  entries.flatMap((entry) => {
    const files = [...new Set(paths.filter((path) => entryTouchedBy(entry, path)))];
    return files.length === 0 ? [] : [{ entry, files }];
  });

const requiredEntries = (
  touched: ReadonlyArray<TouchedEntry>,
  isDriven: (entry: FeatureEntry) => boolean,
): Array<RequiredEntry> => {
  const direct = touched.filter(({ entry, files }) => files.some((file) => entryOwns(entry, file)));
  if (direct.length > 0) return direct.map((item) => ({ ...item, anyOf: null }));
  const [first] = touched;
  if (first === undefined) return [];
  const chosen = touched.find(({ entry }) => isDriven(entry)) ?? first;
  return [{ ...chosen, anyOf: touched.length > 1 ? touched.map(({ entry }) => entry.id) : null }];
};

const undrivenText = ({ entry, files, anyOf }: RequiredEntry): string =>
  anyOf === null
    ? `Feature ${entry.id} (${entry.title}) was not driven at this commit; undriven paths: ${files.join(', ')}`
    : `No feature that uses the changed shared files was driven at this commit; drive any one of: ${anyOf.join(', ')}; changed paths: ${files.join(', ')}`;

export const undrivenEntryReasons = (
  entries: ReadonlyArray<FeatureEntry>,
  paths: ReadonlyArray<string>,
  visitedRoutes: ReadonlyArray<string>,
): Array<DoorReason> =>
  requiredEntries(touchedEntries(entries, paths), (entry) => entryDrivenBy(entry, visitedRoutes))
    .filter(({ entry }) => !entryDrivenBy(entry, visitedRoutes))
    .map((required) => ({
      kind: 'undrivenEntry',
      text: undrivenText(required),
      subjects: [required.entry.id, ...required.files],
    }));

export interface ProofEntry {
  id: string;
  title: string;
  routes: Array<string>;
  files: Array<string>;
  drivenBy: Array<string>;
  anyOf: Array<string> | null;
}

export const entryProofs = (
  entries: ReadonlyArray<FeatureEntry>,
  paths: ReadonlyArray<string>,
  finishedDrives: ReadonlyArray<{ id: string; routes: ReadonlyArray<{ route: string }> }>,
): Array<ProofEntry> => {
  const drivesOf = (entry: FeatureEntry): typeof finishedDrives =>
    finishedDrives.filter((drive) =>
      entryDrivenBy(
        entry,
        drive.routes.map(({ route }) => route),
      ),
    );
  return requiredEntries(touchedEntries(entries, paths), (entry) => drivesOf(entry).length > 0).map(
    ({ entry, files, anyOf }) => ({
      id: entry.id,
      title: entry.title,
      routes: entry.routes,
      files,
      drivenBy: drivesOf(entry).map((drive) => drive.id),
      anyOf,
    }),
  );
};

export const gatesOnFrontEndProof = (mappings: Record<string, CategoryMapping>): boolean =>
  mappings[FEATURE_MAP_CATEGORY]?.kind === 'check';
