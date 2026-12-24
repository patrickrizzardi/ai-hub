import type { MergeApproval } from '@shared/validation/Project';
import type { PullRow } from '@shared/validation/PullList';

import { whenText } from '../logic/pullListModel';

const hubChipKinds = [
  'draft',
  'heldCi',
  'heldProof',
  'heldRefused',
  'waitsNotReady',
  'judgingPush',
  'notJudged',
  'mergesAfterCi',
  'needsYou',
  'merging',
] as const;

export type HubChipKind = (typeof hubChipKinds)[number];

export const isOpen = (pull: PullRow): boolean => pull.state === 'open';

const ciIsForHead = (pull: PullRow): boolean => pull.ci.headSha === pull.headSha;

type CiMarkTone = 'pass' | 'run' | 'fail' | 'none';

export interface CiMarkFacts {
  readonly tone: CiMarkTone;
  readonly label: string;
  readonly title: string;
}

const checksWord = (count: number): string => (count === 1 ? 'check' : 'checks');

export const ciMarkOf = (pull: PullRow): CiMarkFacts => {
  const { ci } = pull;
  if (ci.status === 'none') {
    return { tone: 'none', label: 'No CI', title: 'This project has no CI' };
  }
  if (!ciIsForHead(pull)) {
    return {
      tone: 'run',
      label: 'CI …',
      title: 'CI for the newest push has not reported yet',
    };
  }
  const total = ci.passed + ci.failed + ci.pending + ci.skipped;
  const done = ci.passed + ci.skipped;
  if (ci.failed > 0 || ci.status === 'fail') {
    const names = ci.failedChecks.length === 0 ? '' : `: ${ci.failedChecks.join(', ')}`;
    return {
      tone: 'fail',
      label: `CI failed ${ci.failed}`,
      title: `CI failed, ${ci.failed} ${checksWord(ci.failed)}${names}`,
    };
  }
  if (ci.status === 'pending') {
    return {
      tone: 'run',
      label: `CI ${done}/${total}`,
      title: `CI running: ${done} of ${total} ${checksWord(total)} done`,
    };
  }
  return {
    tone: 'pass',
    label: `CI ${done}/${total}`,
    title: `CI passed: ${done} of ${total} ${checksWord(total)}`,
  };
};

type ProofMarkTone = 'pass' | 'miss' | 'na';

export interface ProofMarkFacts {
  readonly tone: ProofMarkTone;
  readonly label: string;
  readonly title: string;
}

export const proofMarkOf = (pull: PullRow): ProofMarkFacts => {
  const { proof } = pull;
  if (proof === null) {
    return {
      tone: 'na',
      label: 'Proof n/a',
      title: 'No front-end path changed, so nothing needs driving',
    };
  }
  const label = `Proof ${proof.driven}/${proof.total}`;
  if (proof.driven >= proof.total) {
    return {
      tone: 'pass',
      label,
      title: `Proof: ${proof.driven} of ${proof.total} front-end paths driven on this head`,
    };
  }
  const undriven = proof.total - proof.driven;
  return {
    tone: 'miss',
    label,
    title: `No proof: ${undriven} of ${proof.total} front-end ${undriven === 1 ? 'path' : 'paths'} not driven on this head`,
  };
};

export const hubChipOf = (pull: PullRow, merge: MergeApproval | null): HubChipKind | null => {
  if (!isOpen(pull)) {
    return null;
  }
  if (pull.draft) {
    return 'draft';
  }
  const ciState = ciIsForHead(pull) || pull.ci.status === 'none' ? pull.ci.status : 'pending';
  if (ciState === 'fail') {
    return 'heldCi';
  }
  const { verdict } = pull;
  const proofMissing = pull.proof !== null && pull.proof.driven < pull.proof.total;
  const verdictNoProof = verdict !== null && !verdict.onOlderHead && verdict.kind === 'noProof';
  if (proofMissing || verdictNoProof) {
    return 'heldProof';
  }
  if (pull.holdReason !== null) {
    return 'heldRefused';
  }
  if (verdict === null) {
    return 'notJudged';
  }
  if (verdict.onOlderHead) {
    return 'judgingPush';
  }
  if (verdict.kind === 'notReady') {
    return 'waitsNotReady';
  }
  if (ciState === 'pending') {
    return 'mergesAfterCi';
  }
  if (merge === 'always') {
    return 'needsYou';
  }
  if (verdict.kind === 'needsChief' && merge !== 'never') {
    return 'needsYou';
  }
  return 'merging';
};

export const isReadyToMerge = (pull: PullRow, merge: MergeApproval | null): boolean => {
  const chip = hubChipOf(pull, merge);
  return (
    (chip === 'merging' || chip === 'needsYou') && ciIsForHead(pull) && pull.ci.status === 'pass'
  );
};

const prFilters = ['ready', 'open', 'merged'] as const;

export type PrFilter = (typeof prFilters)[number];

export const DEFAULT_PR_FILTER: PrFilter = 'ready';

export interface FilterCounts {
  readonly ready: number;
  readonly open: number;
  readonly merged: number;
}

export const filterCountsOf = <Pull extends PullRow>(
  pulls: ReadonlyArray<Pull>,
  mergeOf: (pull: Pull) => MergeApproval | null,
): FilterCounts => ({
  ready: pulls.filter((pull) => isReadyToMerge(pull, mergeOf(pull))).length,
  open: pulls.filter(isOpen).length,
  merged: pulls.filter((pull) => pull.state === 'merged').length,
});

export const inFilter = <Pull extends PullRow>(
  pulls: ReadonlyArray<Pull>,
  filter: PrFilter,
  mergeOf: (pull: Pull) => MergeApproval | null,
): Array<Pull> => {
  const keep = {
    ready: (pull: Pull): boolean => isReadyToMerge(pull, mergeOf(pull)),
    open: isOpen,
    merged: (pull: Pull): boolean => pull.state === 'merged',
  }[filter];
  return pulls.filter(keep);
};

export interface HiddenOpen {
  readonly total: number;
  readonly drafts: number;
  readonly held: number;
  readonly sentence: string;
}

const plural = (count: number, singular: string): string =>
  `${count} ${count === 1 ? singular : `${singular}s`}`;

export const hiddenOpenOf = <Pull extends PullRow>(
  pulls: ReadonlyArray<Pull>,
  mergeOf: (pull: Pull) => MergeApproval | null,
): HiddenOpen | null => {
  const open = pulls.filter(isOpen);
  const hidden = open.filter((pull) => !isReadyToMerge(pull, mergeOf(pull)));
  if (hidden.length === 0) {
    return null;
  }
  const drafts = hidden.filter((pull) => pull.draft).length;
  const held = hidden.length - drafts;
  const parts = [
    ...(drafts === 0 ? [] : [plural(drafts, 'draft')]),
    ...(held === 0 ? [] : [`${held} held or waiting on CI`]),
  ];
  const lead =
    hidden.length === open.length
      ? `${hidden.length} open, none ready`
      : `${hidden.length} more open, not ready`;
  return { total: hidden.length, drafts, held, sentence: `${lead}: ${parts.join(', ')}.` };
};

const STALE_SYNC_MS = 15 * 60_000;

export type SyncCue =
  | { readonly kind: 'none' }
  | { readonly kind: 'fresh'; readonly at: Date }
  | { readonly kind: 'stale'; readonly at: Date; readonly minutes: number }
  | { readonly kind: 'failing'; readonly at: Date | null };

export interface SyncReading {
  readonly syncedAt: string | null;
  readonly syncFailing: boolean;
}

export const syncCueOf = (readings: ReadonlyArray<SyncReading>, now: Date): SyncCue => {
  const times = readings.flatMap((reading) =>
    reading.syncedAt === null ? [] : [new Date(reading.syncedAt)],
  );
  const oldest = [...times].sort((first, second) => first.getTime() - second.getTime())[0] ?? null;
  if (readings.some((reading) => reading.syncFailing)) {
    return { kind: 'failing', at: oldest };
  }
  if (oldest === null) {
    return { kind: 'none' };
  }
  const age = now.getTime() - oldest.getTime();
  return age > STALE_SYNC_MS
    ? { kind: 'stale', at: oldest, minutes: Math.floor(age / 60_000) }
    : { kind: 'fresh', at: oldest };
};

export const updatedTextOf = (pull: PullRow, now: Date): string => {
  const { text } = whenText(pull, now);
  return pull.state === 'open' && text.startsWith('yesterday') ? `updated ${text}` : text;
};
