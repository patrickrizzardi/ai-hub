import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';
import type { MergeApproval } from '@shared/validation/Project';
import type { SessionPullRow as SessionPull } from '@shared/validation/SessionPulls';

import {
  CiMark,
  GithubLink,
  GithubState,
  HubChip,
  ProofMark,
} from '../../pulls/status/PrStatusMarks';
import { ciMarkOf, isOpen, proofMarkOf, updatedTextOf } from '../../pulls/status/prStatusModel';

type StationTone = 'ok' | 'bad' | 'mid';

const stationClass: Record<StationTone, string> = {
  ok: 'border-ok-edge',
  bad: 'border-crit-edge bg-[linear-gradient(var(--color-crit-wash),var(--color-crit-wash)),var(--color-surface-2)]',
  mid: 'border-line-strong',
};

const wireClass: Record<StationTone, string> = {
  ok: 'border-t border-ok-edge',
  bad: 'border-t border-dashed border-crit-edge',
  mid: 'border-t border-line-strong',
};

const Station = ({
  tone,
  children,
}: {
  readonly tone: StationTone;
  readonly children: ReactNode;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex h-6 items-center rounded-chip border bg-surface px-[7px] text-small',
      stationClass[tone],
    )}
  >
    {children}
  </span>
);

const Wire = ({ tone }: { readonly tone: StationTone }): ReactElement => (
  <span aria-hidden="true" className={cx('h-0 w-3.5 flex-none', wireClass[tone])} />
);

const ciStationTones = { pass: 'ok', fail: 'bad', run: 'mid', none: 'mid' } as const;

const proofStationTones = { pass: 'ok', miss: 'bad', na: 'mid', pending: 'mid' } as const;

const ciToneOf = (pull: SessionPull): StationTone => ciStationTones[ciMarkOf(pull).tone];

const proofToneOf = (pull: SessionPull): StationTone => proofStationTones[proofMarkOf(pull).tone];

const lineToneOf = (stations: ReadonlyArray<{ tone: StationTone }>): StationTone => {
  if (stations.every((station) => station.tone === 'ok')) {
    return 'ok';
  }
  return stations.some((station) => station.tone === 'bad') ? 'bad' : 'mid';
};

const SignalLine = ({
  pull,
  merge,
}: {
  readonly pull: SessionPull;
  readonly merge: MergeApproval | null;
}): ReactElement => {
  if (!isOpen(pull)) {
    return (
      <span className="flex flex-wrap items-center gap-y-1.5 [grid-area:sig]">
        <Station tone="mid">
          <GithubState pull={pull} />
        </Station>
      </span>
    );
  }
  const githubTone: StationTone = pull.draft ? 'mid' : 'ok';
  const stations: ReadonlyArray<{ tone: StationTone; node: ReactElement }> = [
    { tone: githubTone, node: <GithubState pull={pull} /> },
    { tone: ciToneOf(pull), node: <CiMark pull={pull} /> },
    { tone: proofToneOf(pull), node: <ProofMark pull={pull} /> },
  ];
  const lastWire = lineToneOf(stations);
  return (
    <span className="flex flex-wrap items-center gap-y-1.5 [grid-area:sig]">
      {stations.map((station, index) => (
        <span key={index} className="inline-flex items-center">
          {index === 0 ? null : <Wire tone={stations[index - 1]?.tone ?? 'mid'} />}
          <Station tone={station.tone}>{station.node}</Station>
        </span>
      ))}
      <Wire tone={lastWire} />
      <HubChip pull={pull} merge={merge} />
    </span>
  );
};

interface SessionPullRowProps {
  readonly pull: SessionPull;
  readonly sessionId: string;
  readonly merge: MergeApproval | null;
  readonly now: Date;
}

export const SessionPullRowBody = ({
  pull,
  sessionId,
  merge,
  now,
}: SessionPullRowProps): ReactElement => {
  const openedBelow = pull.openedBySessionId !== sessionId && pull.openedByAgent !== null;
  return (
    <span className="@container block">
      <span
        title={`#${pull.number} ${pull.title}`}
        className="grid grid-cols-[44px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-1 py-[3px] [grid-template-areas:'num_ttl'_'num_sig'_'num_when'] @max-[480px]:min-h-16 @max-[480px]:grid-cols-1 @max-[480px]:[grid-template-areas:'num'_'ttl'_'sig'_'when']"
      >
        <span className="pt-px font-mono text-ui font-medium text-dim [grid-area:num] @max-[480px]:flex @max-[480px]:min-h-[34px] @max-[480px]:items-center">
          #{pull.number}
        </span>
        <span className="line-clamp-2 pr-20 text-row leading-[1.35] font-medium [grid-area:ttl] @max-[480px]:pr-0">
          <span className="mr-1.5 inline-block rounded-chip border border-line-strong px-1 py-0.5 align-[1px] font-mono text-micro leading-none text-dim">
            {pull.baseRef}
          </span>
          {pull.title}
        </span>
        <SignalLine pull={pull} merge={merge} />
        <span className="font-mono text-small leading-[1.45] text-dim [grid-area:when]">
          {updatedTextOf(pull, now)}
          {openedBelow ? (
            <span className="font-sans whitespace-nowrap"> · by {pull.openedByAgent}</span>
          ) : null}
        </span>
      </span>
    </span>
  );
};

export const SessionPullLink = ({ pull }: { readonly pull: SessionPull }): ReactElement => (
  <GithubLink
    pull={pull}
    look="short"
    rowReach
    className="absolute top-[10px] right-3 max-sm:top-[5px] max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-end"
  />
);
