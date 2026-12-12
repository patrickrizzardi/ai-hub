import type { DoorReason, DoorVerdictKind } from '../../../shared/validation/DoorVerdict';
import { checksNotPassed, checksNotReported } from './checkReports';
import { checkDefinitionDoors } from './checkDefinitionDoors';
import { doorsOfLabel, doorsOfPath, isDataPath } from './doors';
import type { Door } from './doors';
import type { BaseFilesFacts } from './baseFiles';
import { entryDrivenBy, entryTouchedBy } from './featureMap';
import type { FeatureEntry } from './featureMap';
import { mappedChecks, VERIFICATION_MANIFEST_PATH } from './manifest';
import type { CategoryMapping } from './manifest';
import { readinessOf } from './readiness';
import { FEATURE_MAP_CATEGORY } from './verificationCategories';

/*
 * The verdict of one pull request at one head commit, from facts already read (gather.ts): pure, so
 * every rule is testable on its own. Order: any one-way door is needsChief, whatever else is true;
 * then anything missing is noProof; only a pull request with nothing missing is wouldAutoMerge.
 * Nothing here merges anything.
 */

export type ChangedFileStatus = 'added' | 'modified' | 'removed' | 'renamed' | 'other';

export interface ChangedFile {
  path: string;
  status: ChangedFileStatus;
  // a rename's old path
  previousPath: string | null;
}

export interface PullFacts {
  files: ReadonlyArray<ChangedFile>;
  // false when the list of changed files is not the whole diff
  filesComplete: boolean;
  labels: ReadonlyArray<string>;
  // GitHub reports the pull request as conflicting with its base
  conflicted: boolean;
}

export interface CiFacts {
  checks: ReadonlyArray<{ name: string; verdict: 'pass' | 'fail' | 'pending' | 'skipped' }>;
  // workflow runs on the head commit not finished yet
  running: number;
}

export type MapFacts =
  | { kind: 'ok'; entries: ReadonlyArray<FeatureEntry> }
  | { kind: 'missing' }
  | { kind: 'unreadable'; problem: string };

export type ManifestFacts =
  | { kind: 'ok'; mappings: Record<string, CategoryMapping> }
  | { kind: 'missing' }
  | { kind: 'unreadable'; problem: string }
  | { kind: 'invalid'; problem: string };

export type ProtectionFacts =
  | { kind: 'ok'; required: ReadonlyArray<string> }
  | { kind: 'noPermission'; problem: string }
  | { kind: 'unreadable'; problem: string };

export interface VerdictFacts {
  pull: PullFacts;
  ci: CiFacts;
  map: MapFacts;
  manifest: ManifestFacts;
  protection: ProtectionFacts;
  baseFiles: BaseFilesFacts;
  baseRef: string;
  // the routes visited by the finished drives of this pull request at this head commit
  visitedRoutes: ReadonlyArray<string>;
}

export interface Decision {
  verdict: DoorVerdictKind;
  reasons: Array<DoorReason>;
  missing: Array<string>;
}

// Every path a pull request's files touch: each file's path and a rename's old path.
export const changedPaths = (files: ReadonlyArray<ChangedFile>): Array<string> =>
  files.flatMap((file) =>
    file.previousPath === null ? [file.path] : [file.path, file.previousPath],
  );

const unique = (items: ReadonlyArray<string>): Array<string> => [...new Set(items)];

const doorReasons = (
  { files, filesComplete, labels }: PullFacts,
  declared: ReadonlyArray<Door>,
): Array<DoorReason> => {
  const reasons: Array<DoorReason> = [];
  if (!filesComplete) {
    reasons.push({
      kind: 'diff',
      text: 'The changed files could not all be read, so no one-way door can be ruled out',
      subjects: [],
    });
  }
  const byDoor = new Map<string, Set<string>>();
  const add = (door: string, subject: string): void => {
    byDoor.set(door, (byDoor.get(door) ?? new Set()).add(subject));
  };
  for (const file of files) {
    const paths = file.previousPath === null ? [file.path] : [file.path, file.previousPath];
    for (const path of paths) {
      for (const door of doorsOfPath(path, declared)) add(door, path);
    }
    const removedPath = file.status === 'removed' ? file.path : file.previousPath;
    if (removedPath !== null && isDataPath(removedPath)) add('deletions', removedPath);
  }
  for (const label of labels) {
    for (const door of doorsOfLabel(label)) add(door, `label ${label}`);
  }
  for (const [door, subjects] of byDoor) {
    reasons.push({
      kind: 'door',
      text: `One-way door (${door}): ${[...subjects].join(', ')}`,
      subjects: [...subjects],
    });
  }
  return reasons;
};

const ciReason = ({ checks, running }: CiFacts): DoorReason | null => {
  const failed = checks.filter((check) => check.verdict === 'fail').map((check) => check.name);
  if (failed.length > 0) {
    return { kind: 'ci', text: `CI is red: ${failed.join(', ')}`, subjects: failed };
  }
  const pending = checks.filter((check) => check.verdict === 'pending').map((check) => check.name);
  if (pending.length > 0 || running > 0) {
    return {
      kind: 'ci',
      text: `CI has not finished${pending.length === 0 ? '' : `: ${pending.join(', ')}`}${running === 0 ? '' : ` (${running} workflow runs not finished)`}`,
      subjects: pending,
    };
  }
  if (!checks.some((check) => check.verdict === 'pass')) {
    return { kind: 'ci', text: 'No CI check has passed on this commit', subjects: [] };
  }
  return null;
};

const notReadyReasons = (
  facts: VerdictFacts,
): { reasons: Array<DoorReason>; missing: Array<string> } => {
  const { missing, unreadable } = readinessOf(facts);
  const reasons: Array<DoorReason> = unreadable.map((problem) => ({
    kind: 'notReady',
    text: `Readiness for auto-merge could not be read: ${problem}`,
    subjects: [],
  }));
  if (missing.length > 0) {
    reasons.unshift({
      kind: 'notReady',
      text: `Project not ready for auto-merge, missing: ${missing.join('; ')}`,
      subjects: missing,
    });
  }
  return { reasons, missing };
};

const mappedCheckReasons = (
  mappings: Record<string, CategoryMapping>,
  ci: CiFacts,
): Array<DoorReason> => {
  const notPassed = checksNotPassed(mappedChecks(mappings), ci);
  return notPassed.length === 0
    ? []
    : [
        {
          kind: 'ci',
          text: `Checks the manifest names did not pass on this commit: ${notPassed.join(', ')}`,
          subjects: notPassed,
        },
      ];
};

const protectionReasons = (protection: ProtectionFacts, ci: CiFacts): Array<DoorReason> => {
  if (protection.kind !== 'ok') return [];
  const unreported = checksNotReported(protection.required, ci);
  return unreported.length === 0
    ? []
    : [
        {
          kind: 'ci',
          text: `Checks the base branch requires did not report on this commit: ${unreported.join(', ')}`,
          subjects: unreported,
        },
      ];
};

const featureProofReasons = (
  map: Extract<MapFacts, { kind: 'ok' }>,
  facts: VerdictFacts,
): Array<DoorReason> => {
  const reasons: Array<DoorReason> = [];
  const paths = changedPaths(facts.pull.files);
  const unmapped = unique(
    paths.filter((path) => !map.entries.some((entry) => entryTouchedBy(entry, path))),
  );
  if (unmapped.length > 0) {
    reasons.push({
      kind: 'unmappedFile',
      text: `Changed files in no feature-map entry: ${unmapped.join(', ')}`,
      subjects: unmapped,
    });
  }
  for (const entry of map.entries) {
    const touching = unique(paths.filter((path) => entryTouchedBy(entry, path)));
    if (touching.length === 0 || entryDrivenBy(entry, facts.visitedRoutes)) continue;
    reasons.push({
      kind: 'undrivenEntry',
      text: `Feature ${entry.id} (${entry.title}) was not driven at this commit; undriven paths: ${touching.join(', ')}`,
      subjects: [entry.id, ...touching],
    });
  }
  return reasons;
};

const proofReasons = (facts: VerdictFacts): Array<DoorReason> => {
  const reasons: Array<DoorReason> = [];
  const ci = ciReason(facts.ci);
  if (ci !== null) reasons.push(ci);
  if (facts.manifest.kind !== 'ok') return reasons;
  const { mappings } = facts.manifest;
  reasons.push(
    ...mappedCheckReasons(mappings, facts.ci),
    ...protectionReasons(facts.protection, facts.ci),
  );
  if (mappings[FEATURE_MAP_CATEGORY]?.kind === 'check' && facts.map.kind === 'ok') {
    reasons.push(...featureProofReasons(facts.map, facts));
  }
  return reasons;
};

const CONFLICT_REASON: DoorReason = {
  kind: 'conflict',
  text: 'GitHub reports merge conflicts with the base branch: the author must resolve them',
  subjects: [],
};

export const decideVerdict = (facts: VerdictFacts): Decision => {
  if (facts.pull.conflicted) {
    return { verdict: 'noProof', reasons: [CONFLICT_REASON], missing: [] };
  }
  const declared =
    facts.manifest.kind === 'ok' ? checkDefinitionDoors(facts.manifest.mappings) : [];
  const doors = doorReasons(facts.pull, declared);
  const notReady = notReadyReasons(facts);
  const paths = changedPaths(facts.pull.files);
  const declaredNames = new Set(declared.map((door) => door.name));
  const changesWhatJudgesIt =
    paths.includes(VERIFICATION_MANIFEST_PATH) ||
    paths.some((path) => doorsOfPath(path, declared).some((name) => declaredNames.has(name)));
  if (notReady.missing.length > 0 && !changesWhatJudgesIt) {
    return {
      verdict: 'notReady',
      reasons: [...notReady.reasons, ...doors],
      missing: notReady.missing,
    };
  }
  const stopsForChief = [...doors, ...notReady.reasons];
  if (stopsForChief.length > 0) {
    return { verdict: 'needsChief', reasons: stopsForChief, missing: [] };
  }
  const missing = proofReasons(facts);
  if (missing.length > 0) return { verdict: 'noProof', reasons: missing, missing: [] };
  return { verdict: 'wouldAutoMerge', reasons: [], missing: [] };
};
