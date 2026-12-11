export type VerdictKind = 'needsChief' | 'wouldAutoMerge' | 'noProof' | 'notReady';

export type DriveStatus = 'open' | 'finished' | 'abandoned' | 'failed';

export interface ProofRoute {
  readonly route: string;
  readonly at: string;
}

export interface ProofDrive {
  readonly id: string;
  readonly status: DriveStatus;
  readonly sessionId: string | null;
  readonly artifactId: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly routes: ReadonlyArray<ProofRoute>;
}

export interface TouchedEntry {
  readonly id: string;
  readonly title: string;
  readonly fileCount: number;
  readonly drivenBy: ReadonlyArray<string>;
}

export interface CiCheck {
  readonly name: string;
  readonly verdict: 'pass' | 'fail' | 'pending' | 'skipped';
}

export interface CiFacts {
  readonly checks: ReadonlyArray<CiCheck>;
  readonly running: number;
}

export interface TaggedDrive {
  readonly drive: ProofDrive;
  readonly tag: string;
}

export const tagDrives = (drives: ReadonlyArray<ProofDrive>): Array<TaggedDrive> =>
  [...drives]
    .sort((first, second) => Date.parse(first.startedAt) - Date.parse(second.startedAt))
    .map((drive, index) => ({ drive, tag: `D${index + 1}` }));

export interface RouteStation {
  readonly route: string;
  readonly number: number;
  readonly offsetSeconds: number;
}

export const stationsOf = (drive: ProofDrive): Array<RouteStation> =>
  drive.routes.map((entry, index) => ({
    route: entry.route,
    number: index + 1,
    offsetSeconds: Math.max(0, (Date.parse(entry.at) - Date.parse(drive.startedAt)) / 1000),
  }));

export const provesPaths = (drive: ProofDrive): boolean => drive.status === 'finished';

export interface CiSummary {
  readonly state: 'passed' | 'failed' | 'running' | 'none';
  readonly total: number;
  readonly done: number;
  readonly failing: ReadonlyArray<string>;
}

export const ciSummaryOf = (ci: CiFacts | null): CiSummary => {
  if (ci === null || ci.checks.length === 0) {
    return { state: 'none', total: 0, done: 0, failing: [] };
  }
  const failing = ci.checks.filter((check) => check.verdict === 'fail').map((check) => check.name);
  const done = ci.checks.filter((check) => check.verdict !== 'pending').length;
  const total = ci.checks.length;
  if (failing.length > 0) {
    return { state: 'failed', total, done, failing };
  }
  if (done < total || ci.running > 0) {
    return { state: 'running', total, done, failing };
  }
  return { state: 'passed', total, done, failing };
};

export interface CoverageSummary {
  readonly touched: number;
  readonly driven: number;
  readonly undriven: ReadonlyArray<TouchedEntry>;
}

export const coverageOf = (entries: ReadonlyArray<TouchedEntry>): CoverageSummary => {
  const undriven = entries.filter((entry) => entry.drivenBy.length === 0);
  return { touched: entries.length, driven: entries.length - undriven.length, undriven };
};
