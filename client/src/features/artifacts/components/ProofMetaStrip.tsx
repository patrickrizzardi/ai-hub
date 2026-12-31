import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactFrame, ArtifactProof } from '../api/types';
import type { NameLookup } from '../logic/nameLookup';
import type { HeadStanding } from '../logic/proofFrames';
import { formatClock, shortSha } from '../logic/proofFrames';
import { LookedUpName } from './Atoms';
import { LINK_CLASS } from '@/components/ui/linkClass';

const dateTimeText = (iso: string): string => {
  const at = new Date(iso);
  const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const time = at.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${day} ${time}`;
};

const Fact = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <span className="flex items-center gap-1.5 whitespace-nowrap max-sm:whitespace-normal">
    <span className="text-dim">{label}</span>
    {children}
  </span>
);

const Sha = ({ sha }: { readonly sha: string }): ReactElement => (
  <span className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-small text-fg ring-1 ring-line ring-inset">
    {shortSha(sha)}
  </span>
);

interface ProofMetaStripProps {
  readonly frame: ArtifactFrame;
  readonly proof: ArtifactProof;
  readonly agentName: NameLookup | null;
  readonly durationSeconds: number | null;
  readonly imageSize: { width: number; height: number } | null;
  readonly standing: HeadStanding;
  readonly newestHeadSha: string | null;
}

const StandingChip = ({
  standing,
  newestHeadSha,
}: {
  readonly standing: HeadStanding;
  readonly newestHeadSha: string | null;
}): ReactElement | null => {
  if (standing === 'unknown') {
    return null;
  }
  const current = standing === 'current';
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-chip px-1.5 py-0.5 text-small ring-1 ring-inset',
        current ? 'bg-ok-soft text-ok ring-ok-edge' : 'bg-warn-wash text-warn ring-warn-hair',
      )}
    >
      <Icon name={current ? 'check' : 'warn'} size={11} />
      {current
        ? 'current head'
        : `older head · PR is now at ${newestHeadSha === null ? '' : shortSha(newestHeadSha)}`}
    </span>
  );
};

export const ProofMetaStrip = ({
  frame,
  proof,
  agentName,
  durationSeconds,
  imageSize,
  standing,
  newestHeadSha,
}: ProofMetaStripProps): ReactElement => {
  const video = frame.kind === 'video';
  return (
    <div
      aria-label="Recording details"
      className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line-solid bg-rail px-4 py-2.5 text-label max-sm:flex-col max-sm:items-start max-sm:gap-y-2.5 max-sm:py-3"
    >
      <span className="flex items-center gap-1.5 text-prose">
        <Icon name={video ? 'play' : 'image'} size={13} className="text-dim" />
        {video ? 'Video' : 'Screenshot'}
        {video && durationSeconds !== null ? (
          <span className="font-mono text-small text-dim">{formatClock(durationSeconds)}</span>
        ) : null}
        {!video && imageSize !== null ? (
          <span className="font-mono text-small text-dim">
            {imageSize.width} × {imageSize.height}
          </span>
        ) : null}
      </span>
      <Fact label="Recorded">
        <span className="text-prose">{dateTimeText(proof.recordedAt)}</span>
      </Fact>
      {proof.sessionId === null ? null : (
        <Fact label="Session">
          <Link
            to={`/sessions?id=${proof.sessionId}`}
            className={cx(LINK_CLASS, 'font-mono text-small')}
          >
            {proof.sessionId.slice(0, 8)}…
          </Link>
          {agentName === null ? null : (
            <span className="text-prose">
              <LookedUpName lookup={agentName} thing="agent" />
            </span>
          )}
        </Fact>
      )}
      {proof.prNumber === null ? null : (
        <Fact label="PR">
          <span className="font-mono text-small text-acc">#{proof.prNumber}</span>
          {proof.prHeadSha === null ? null : (
            <>
              <span className="text-dim">head</span>
              <Sha sha={proof.prHeadSha} />
              <StandingChip standing={standing} newestHeadSha={newestHeadSha} />
            </>
          )}
        </Fact>
      )}
    </div>
  );
};
