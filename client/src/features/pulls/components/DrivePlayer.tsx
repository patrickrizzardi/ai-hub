import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';

import { useArtifact } from '../../artifacts/api/queries';
import { formatClock, shortSha } from '../../artifacts/logic/proofFrames';
import { ShotChips } from './ShotChips';
import { DriveStage } from './DriveStage';
import { DriveStatusChip, TagChip } from './DriveStatusChip';
import { RouteLine } from './RouteLine';
import type { TaggedDrive } from '../logic/proofModel';
import { stationsOf } from '../logic/proofModel';
import { LINK_CLASS } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

const clockText = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const stampText = (iso: string): string => {
  const at = new Date(iso);
  const day = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const time = at.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${day} ${time}`;
};

interface DrivePlayerProps {
  readonly entry: TaggedDrive;
  readonly agentName: string | null;
  readonly headSha: string;
}

export const DrivePlayer = ({ entry, agentName, headSha }: DrivePlayerProps): ReactElement => {
  const { drive, tag } = entry;
  const artifact = useArtifact(drive.artifactId);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const stations = stationsOf(drive);
  const endedAt = drive.endedAt === null ? null : Date.parse(drive.endedAt);
  const driveSeconds = endedAt === null ? null : (endedAt - Date.parse(drive.startedAt)) / 1000;
  const lineSeconds = duration ?? driveSeconds ?? 0;
  const video = artifact.data?.frames.find((frame) => frame.kind === 'video');
  const shots = artifact.data?.frames.filter((frame) => frame.kind === 'screenshot') ?? [];

  const proof = artifact.data?.proof;
  const recordedWords =
    proof === undefined || proof === null
      ? `Started ${stampText(drive.startedAt)}`
      : `Recorded ${stampText(proof.recordedAt)}`;

  const seek = (seconds: number): void => {
    const player = videoRef.current;
    if (player === null) {
      return;
    }
    player.currentTime = seconds;
  };

  return (
    <div className="mx-auto grid w-full max-w-[820px] gap-1">
      <div className="mb-2 flex flex-wrap items-center gap-2.5">
        <TagChip tag={tag} />
        <b className="text-body font-semibold">{agentName ?? 'Agent'}</b>
        {drive.sessionId === null ? null : (
          <Link
            to={`/sessions?id=${drive.sessionId}`}
            className={cx(
              LINK_CLASS,
              'inline-flex items-center font-mono text-small max-sm:min-h-11',
            )}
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
        <DriveStage
          drive={drive}
          tag={tag}
          artifact={artifact}
          video={video}
          videoRef={videoRef}
          onDuration={setDuration}
          onTime={setCurrent}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-1.5 text-small text-dim">
        <span className="font-mono text-meta">
          {recordedWords} · head {shortSha(headSha)}
          {drive.artifactId === null ? '' : ' ·'}
        </span>
        {drive.artifactId === null ? null : (
          <Link
            to={`/artifacts/${drive.artifactId}`}
            className={cx(LINK_CLASS, 'inline-flex items-center text-label max-sm:min-h-11')}
          >
            Open in viewer
          </Link>
        )}
      </div>
      <div className="mt-2.5">
        <h3 className="m-0 text-meta font-semibold tracking-[0.02em] text-dim">
          Route line · {plural(stations.length, 'route')}{' '}
          {drive.status === 'finished' ? 'visited, in order' : 'reached before it stopped'}
        </h3>
        <RouteLine
          stations={stations}
          durationSeconds={lineSeconds}
          currentSeconds={current}
          seekable={video !== undefined && duration !== null}
          onSeek={seek}
        />
        <ShotChips shots={shots} artifactId={drive.artifactId} />
      </div>
    </div>
  );
};
