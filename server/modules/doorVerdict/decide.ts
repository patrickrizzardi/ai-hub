import type { DoorReason, DoorVerdictKind } from '../../../shared/validation/DoorVerdict';
import { doorsOfLabel, doorsOfPath, isDataPath } from './doors';
import { entryDrivenBy, entryTouchedBy, FEATURE_MAP_PATH } from './featureMap';
import type { FeatureEntry } from './featureMap';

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

export interface VerdictFacts {
  pull: PullFacts;
  ci: CiFacts;
  map: MapFacts;
  // the routes visited by the finished drives of this pull request at this head commit
  visitedRoutes: ReadonlyArray<string>;
}

export interface Decision {
  verdict: DoorVerdictKind;
  reasons: Array<DoorReason>;
}

// Every path a pull request's files touch: each file's path and a rename's old path.
export const changedPaths = (files: ReadonlyArray<ChangedFile>): Array<string> =>
  files.flatMap((file) =>
    file.previousPath === null ? [file.path] : [file.path, file.previousPath],
  );

const unique = (items: ReadonlyArray<string>): Array<string> => [...new Set(items)];

const doorReasons = ({ files, filesComplete, labels }: PullFacts): Array<DoorReason> => {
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
      for (const door of doorsOfPath(path)) add(door, path);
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

const proofReasons = (facts: VerdictFacts): Array<DoorReason> => {
  const reasons: Array<DoorReason> = [];
  const ci = ciReason(facts.ci);
  if (ci !== null) reasons.push(ci);
  const { map } = facts;
  if (map.kind === 'missing') {
    reasons.push({
      kind: 'map',
      text: `No feature map: ${FEATURE_MAP_PATH} does not exist at this commit, so no touched feature can be proven`,
      subjects: [FEATURE_MAP_PATH],
    });
    return reasons;
  }
  if (map.kind === 'unreadable') {
    reasons.push({ kind: 'map', text: map.problem, subjects: [FEATURE_MAP_PATH] });
    return reasons;
  }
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

export const decideVerdict = (facts: VerdictFacts): Decision => {
  const doors = doorReasons(facts.pull);
  if (doors.length > 0) return { verdict: 'needsChief', reasons: doors };
  const missing = proofReasons(facts);
  if (missing.length > 0) return { verdict: 'noProof', reasons: missing };
  return { verdict: 'wouldAutoMerge', reasons: [] };
};
