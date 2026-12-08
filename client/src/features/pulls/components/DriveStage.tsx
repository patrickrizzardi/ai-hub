import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement, Ref } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';

import { ProofMedia } from '../../artifacts/components/ProofMedia';
import type { ArtifactDetail, ArtifactFrame } from '../../artifacts/api/types';
import type { ApiError } from '../../library/api/http';
import type { ProofDrive } from '../logic/proofModel';

const noRecordingWords = (status: TaggedDrive['drive']['status']): string => {
  if (status === 'abandoned') {
    return 'The hub stopped while this drive’s browser was open, so no video or screenshots were stored. The routes it reached before then are listed. An abandoned drive proves no path.';
  }
  if (status === 'failed') {
    return 'Recording could not be stored. A failed drive proves no path.';
  }
  if (status === 'open') {
    return 'The drive is still running. Its video appears when the agent ends it.';
  }
  return 'The recording of this drive was removed.';
};

interface DriveStageProps {
  readonly drive: ProofDrive;
  readonly tag: string;
  readonly artifact: UseQueryResult<ArtifactDetail, ApiError>;
  readonly video: ArtifactFrame | undefined;
  readonly videoRef: Ref<HTMLVideoElement>;
  readonly onDuration: (seconds: number) => void;
  readonly onTime: (seconds: number) => void;
}

export const DriveStage = ({
  drive,
  tag,
  artifact,
  video,
  videoRef,
  onDuration,
  onTime,
}: DriveStageProps): ReactElement => {
  if (drive.artifactId === null) {
    return (
      <div
        role="status"
        className="m-auto grid max-w-[420px] justify-items-center gap-2 p-6 text-center"
      >
        <span className="flex items-center gap-2 text-ui font-medium text-fg">
          <Icon name="warn" size={15} className="text-warn" />
          No recording
        </span>
        <span className="text-label leading-normal text-dim">{noRecordingWords(drive.status)}</span>
      </div>
    );
  }
  if (artifact.isPending) {
    return (
      <div role="status" className="m-auto flex items-center gap-2 text-ui text-dim">
        <Spinner size={13} label="Loading the recording" />
        Loading the recording…
      </div>
    );
  }
  if (artifact.isError) {
    return (
      <div
        role="status"
        className="m-auto grid max-w-[360px] justify-items-center gap-2 p-6 text-center"
      >
        <span className="flex items-center gap-2 text-ui font-medium text-fg">
          <Icon name="crossCircle" size={15} className="text-crit" />
          The recording didn’t load
        </span>
        <span className="text-label leading-normal text-dim">
          {artifact.error.message} The drive and its routes are still here.
        </span>
        <Button variant="secondary" size="sm" onClick={() => inBackground(artifact.refetch())}>
          <Icon name="retry" size={13} />
          Try again
        </Button>
      </div>
    );
  }
  if (video === undefined) {
    return (
      <div role="status" className="m-auto grid max-w-[360px] gap-2 p-6 text-center">
        <span className="text-ui font-medium text-fg">No video was stored</span>
        <span className="text-label leading-normal text-dim">
          Only this drive’s screenshots were kept. They are listed under the route line.
        </span>
      </div>
    );
  }
  return (
    <ProofMedia
      kind="video"
      mediaId={video.content}
      label={`Drive ${tag}`}
      videoRef={videoRef}
      onVideoMetadata={onDuration}
      onTime={onTime}
      mediaClassName="size-full object-contain"
    />
  );
};
