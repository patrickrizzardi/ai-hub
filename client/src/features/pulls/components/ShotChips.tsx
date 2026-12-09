import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';

import type { ArtifactFrame } from '../../artifacts/api/types';

interface ShotChipsProps {
  readonly shots: ReadonlyArray<ArtifactFrame>;
  readonly artifactId: string | null;
}

export const ShotChips = ({ shots, artifactId }: ShotChipsProps): ReactElement | null =>
  shots.length === 0 ? null : (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-meta font-semibold tracking-[0.02em] text-dim">Screenshots</span>
      {shots.map((shot, index) => (
        <Link
          key={shot.id}
          to={`/artifacts/${artifactId ?? ''}`}
          className="inline-flex items-center gap-1 rounded-chip bg-surface-2 px-[5px] py-[3px] font-mono text-small text-fg ring-1 ring-line ring-inset hover:bg-hover max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center"
          title={shot.label}
        >
          <Icon name="image" size={11} />S{index + 1}
        </Link>
      ))}
    </div>
  );
