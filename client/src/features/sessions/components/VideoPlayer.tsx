import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { useFileGone } from '../api/files';
import { fileUrl } from '../api/uploads';
import { setWidth, singleHeight } from '../logic/imageLayout';
import { cannotPlayWords, clockOfSeconds, videoCaption } from '../logic/sharedMedia';
import { formatBytes } from '../logic/upload';
import { GoneRow } from './GoneRow';
import { MediaFailure, MediaLoading, mediaBoxLook, RetryButton, useSlowLoad } from './MediaBox';

type Phase = 'loading' | 'ready' | 'failed';

const HAVE_METADATA = 1;
const FIRST_FRAME_FRAGMENT = '#t=0.001';
const WIDESCREEN = 16 / 9;

const PlayButton = ({
  name,
  onPlay,
}: {
  readonly name: string;
  readonly onPlay: () => void;
}): ReactElement => (
  <button
    type="button"
    aria-label={`Play ${name}`}
    onClick={onPlay}
    className="absolute inset-0 z-10 grid place-items-center border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
  >
    <span className="grid size-14 place-items-center rounded-full bg-shade pl-1 text-fg ring-1 ring-line-strong ring-inset">
      <Icon name="play" size={22} />
    </span>
  </button>
);

const VideoBox = ({ file }: { readonly file: SessionFile }): ReactElement => {
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [started, setStarted] = useState(false);
  const [length, setLength] = useState<number | null>(null);
  const [ratio, setRatio] = useState(WIDESCREEN);
  const slow = useSlowLoad(phase === 'loading');
  const player = useRef<HTMLVideoElement>(null);

  const reveal = (element: HTMLVideoElement): void => {
    if (Number.isFinite(element.duration)) {
      setLength(element.duration);
    }
    if (element.videoWidth > 0 && element.videoHeight > 0) {
      setRatio(element.videoWidth / element.videoHeight);
    }
    setPhase('ready');
  };

  useEffect(() => {
    const element = player.current;
    if (element !== null && element.readyState >= HAVE_METADATA) {
      reveal(element);
    }
  }, [attempt]);

  const play = (): void => {
    setStarted(true);
    player.current?.play().catch(() => setPhase('failed'));
  };

  return (
    <div
      className={mediaBoxLook}
      style={{
        aspectRatio: String(ratio),
        width: `min(100%, ${setWidth}px, ${Math.round(singleHeight * ratio)}px)`,
      }}
    >
      {phase === 'failed' ? (
        <MediaFailure words={cannotPlayWords(file)}>
          <a
            href={fileUrl(file.id)}
            download={file.name}
            className={cx(buttonClasses('secondary', 'sm'), 'min-h-7')}
          >
            <Icon name="download" size={13} />
            Download
          </a>
          <RetryButton
            quiet
            onRetry={() => {
              setPhase('loading');
              setStarted(false);
              setAttempt(attempt + 1);
            }}
          />
        </MediaFailure>
      ) : (
        <>
          <video
            key={attempt}
            ref={player}
            src={`${fileUrl(file.id)}${FIRST_FRAME_FRAGMENT}`}
            aria-label={file.name}
            preload="metadata"
            playsInline
            controls={started}
            onLoadedMetadata={(event) => reveal(event.currentTarget)}
            onError={() => setPhase('failed')}
            onPlay={() => setStarted(true)}
            className="block size-full object-contain"
          />
          {phase === 'loading' && slow ? (
            <MediaLoading words={`Loading ${file.name} · ${formatBytes(file.bytes)}`} />
          ) : null}
          {phase === 'ready' && !started ? (
            <>
              <PlayButton name={file.name} onPlay={play} />
              {length === null ? null : (
                <span className="absolute right-2 bottom-2 rounded-chip bg-shade px-[5px] py-0.5 font-mono text-small leading-none text-fg">
                  {clockOfSeconds(length)}
                </span>
              )}
            </>
          ) : null}
        </>
      )}
    </div>
  );
};

export const VideoPlayer = ({ file }: { readonly file: SessionFile }): ReactElement => {
  const gone = useFileGone(file, true);
  if (gone) {
    return (
      <ul aria-label="Files" className="m-0 grid list-none gap-1 p-0">
        <GoneRow file={file} />
      </ul>
    );
  }
  return (
    <div className="grid min-w-0 gap-1.5">
      <VideoBox file={file} />
      <div className="font-mono text-meta leading-[1.3] [overflow-wrap:anywhere] text-dim">
        {videoCaption(file)}
      </div>
    </div>
  );
};
