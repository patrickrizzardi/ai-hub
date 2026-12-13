import type { DoorVerdict } from '../api/queries';
import type {
  CiFacts,
  CiSummary,
  CoverageSummary,
  ProofDrive,
  TaggedDrive,
  TouchedEntry,
  VerdictKind,
} from './proofModel';
import { ciSummaryOf, coverageOf, tagDrives } from './proofModel';

export interface ProofView {
  readonly projectId: number;
  readonly prNumber: number;
  readonly prTitle: string | null;
  readonly prBody: string | null;
  readonly changedFiles: ReadonlyArray<string>;
  readonly changedFileCount: number;
  readonly touchesNoScreen: boolean;
  readonly headSha: string;
  readonly computedAt: string;
  readonly verdict: VerdictKind;
  readonly reasons: ReadonlyArray<string>;
  readonly waivedKinds: ReadonlyArray<{ readonly id: string; readonly reason: string }>;
  readonly mapReason: string | null;
  readonly drives: ReadonlyArray<TaggedDrive>;
  readonly entries: ReadonlyArray<TouchedEntry>;
  readonly ci: CiFacts | null;
  readonly ciSummary: CiSummary;
  readonly coverage: CoverageSummary;
}

export const proofViewOf = (verdict: DoorVerdict): ProofView => {
  const drives: ReadonlyArray<ProofDrive> = verdict.drives;
  const entries: ReadonlyArray<TouchedEntry> = verdict.touchedEntries;
  const ci: CiFacts | null = verdict.ci;
  return {
    projectId: verdict.projectId,
    prNumber: verdict.prNumber,
    prTitle: verdict.prTitle,
    prBody: verdict.prBody,
    changedFiles: verdict.changedFiles,
    changedFileCount: verdict.changedFileCount,
    touchesNoScreen:
      entries.length === 0 && !verdict.reasons.some((reason) => reason.kind === 'map'),
    headSha: verdict.headSha,
    computedAt: verdict.computedAt,
    verdict: verdict.verdict,
    reasons: verdict.reasons.map((reason) => reason.text),
    waivedKinds: verdict.waivedKinds,
    mapReason: verdict.reasons.find((reason) => reason.kind === 'map')?.text ?? null,
    drives: tagDrives(drives),
    entries,
    ci,
    ciSummary: ciSummaryOf(ci),
    coverage: coverageOf(entries),
  };
};

export interface HeadChoice {
  readonly shown: DoorVerdict;
  readonly newestHeadSha: string;
  readonly older: boolean;
}

export const chooseHead = (
  stored: ReadonlyArray<DoorVerdict>,
  wantedHeadSha: string | null,
): HeadChoice | null => {
  const [newest] = stored;
  if (newest === undefined) {
    return null;
  }
  const wanted =
    wantedHeadSha === null
      ? undefined
      : stored.find((row) => row.headSha.startsWith(wantedHeadSha));
  const shown = wanted ?? newest;
  return { shown, newestHeadSha: newest.headSha, older: shown.headSha !== newest.headSha };
};
