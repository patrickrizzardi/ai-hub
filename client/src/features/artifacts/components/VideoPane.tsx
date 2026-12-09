import type { ReactElement } from 'react';

import type { ArtifactFrame } from '../api/types';
import { ProofMedia } from './ProofMedia';

interface VideoPaneProps {
  readonly frame: ArtifactFrame;
  readonly onDuration?: (seconds: number) => void;
}

export const VideoPane = ({ frame, onDuration }: VideoPaneProps): ReactElement => (
  <div className="flex size-full items-center justify-center bg-bg p-4 max-sm:p-0">
    <ProofMedia
      kind="video"
      mediaId={frame.content}
      label={frame.label}
      onVideoMetadata={onDuration}
      mediaClassName="w-full max-w-[1000px] rounded-control ring-1 ring-line-strong max-sm:rounded-none"
    />
  </div>
);
