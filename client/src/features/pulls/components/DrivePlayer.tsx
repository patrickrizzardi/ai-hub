import type { ReactElement } from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import { useArtifact } from '../../artifacts/api/queries';
import { ProofMedia } from '../../artifacts/components/ProofMedia';
import { formatClock, shortSha } from '../../artifacts/logic/proofFrames';
import { DriveStatusChip, TagChip } from './DriveStatusChip';
import { RouteLine } from './RouteLine';
import type { TaggedDrive } from '../logic/proofModel';
import { stationsOf } from '../logic/proofModel';

const clockText = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const stampText = (iso: string): string => {
  const at = new Date(iso);
  const day = at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const time = at.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${day} ${time}`;
};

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

interface DrivePlayerProps {
  readonly entry: TaggedDrive;
  readonly agentName: string | null;
  readonly headSha: string;
}

export const DrivePlayer = ({ entry, agentName, headSha }: DrivePlayerProps): ReactElement => {
  const { drive, tag } = entry;
  const artifact = useArtifact(drive.artifactId ?? '');
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const stations = stationsOf(drive);
  const endedAt = drive.endedAt === null ? null : Date.parse(drive.endedAt);
  const driveSeconds = endedAt === null ? null : (endedAt - Date.parse(drive.startedAt)) / 1000;
  const lineSeconds = duration ?? driveSeconds ?? 0;
  const video = artifact.data?.frames.find((frame) => frame.kind === 'video');
  const shots = artifact.data?.frames.filter((frame) => frame.kind === 'screenshot') ?? [];

  const seek = (seconds: number): void => {
    const player = videoRef.current;
    if (player === null) {
      return;
    }
    player.currentTime = seconds;
  };

  let stage: ReactElement;
  if (drive.artifactId === null) {
    stage = (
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
  } else if (artifact.isPending) {
    stage = (
      <div role="status" className="m-auto flex items-center gap-2 text-ui text-dim">
        <Spinner size={13} label="Loading the recording" />
        Loading the recording…
      </div>
    );
  } else if (artifact.isError) {
    stage = (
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
        <Button variant="secondary" size="sm" onClick={() => void artifact.refetch()}>
          <Icon name="retry" size={13} />
          Try again
        </Button>
      </div>
    );
  } else if (video === undefined) {
    stage = (
      <div role="status" className="m-auto grid max-w-[360px] gap-2 p-6 text-center">
        <span className="text-ui font-medium text-fg">No video was stored</span>
        <span className="text-label leading-normal text-dim">
          Only this drive’s screenshots were kept. They are listed under the route line.
        </span>
      </div>
    );
  } else {
    stage = (
      <ProofMedia
        kind="video"
        mediaId={video.content}
        label={`Drive ${tag}`}
        videoRef={videoRef}
        onVideoMetadata={setDuration}
        onTime={setCurrent}
        mediaClassName="size-full object-contain"
      />
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-[820px] gap-1">
      <div className="mb-2 flex flex-wrap items-center gap-2.5">
        <TagChip tag={tag} />
        <b className="text-body font-semibold">{agentName ?? 'Agent'}</b>
        {drive.sessionId === null ? null : (
          <Link
            to={`/sessions?id=${drive.sessionId}`}
            className="font-mono text-small text-acc underline decoration-acc-dash underline-offset-[3px]"
          >
            {drive.sessionId.slice(0, 8)}…
          </Link>
        )}
        <span className="font-mono text-small text-dim">
          {clockText(drive.startedAt)}
          {drive.endedAt === null ? '' : `–${clockText(drive.endedAt)}`}
          {driveSeconds === null ? '' : ` · ${formatClock(driveSeconds)}`}
        </span>
        <span className="ml-auto">
          <DriveStatusChip status={drive.status} />
        </span>
      </div>
      <div className="relative flex aspect-video w-full overflow-hidden rounded-control bg-black ring-1 ring-line-strong">
        {stage}
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 text-small text-dim">
        <span className="font-mono text-meta">
          {artifact.data?.proof == null
            ? `Started ${stampText(drive.startedAt)}`
            : `Recorded ${stampText(artifact.data.proof.recordedAt)}`}{' '}
          · head {shortSha(headSha)} ·
        </span>
        {drive.artifactId === null ? null : (
          <Link
            to={`/artifacts/${drive.artifactId}`}
            className="text-label text-acc underline decoration-acc-dash underline-offset-[3px]"
          >
            Open in viewer
          </Link>
        )}
      </div>
      <div className="mt-2.5">
        <h3 className="m-0 text-meta font-semibold tracking-[0.02em] text-dim">
          Route line · {stations.length} {stations.length === 1 ? 'route' : 'routes'}{' '}
          {drive.status === 'finished' ? 'visited, in order' : 'reached before it stopped'}
        </h3>
        <RouteLine
          stations={stations}
          durationSeconds={lineSeconds}
          currentSeconds={current}
          seekable={video !== undefined && duration !== null}
          onSeek={seek}
        />
        {shots.length === 0 ? null : (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-meta font-semibold tracking-[0.02em] text-dim">Screenshots</span>
            {shots.map((shot, index) => (
              <Link
                key={shot.id}
                to={`/artifacts/${drive.artifactId ?? ''}`}
                className="inline-flex items-center gap-1 rounded-chip bg-surface-2 px-[5px] py-[3px] font-mono text-small text-fg ring-1 ring-line ring-inset hover:bg-hover"
                title={shot.label}
              >
                <Icon name="image" size={11} />S{index + 1}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
