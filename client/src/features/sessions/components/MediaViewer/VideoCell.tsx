import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { fileUrl } from '../../api/uploads';
import { clockOfSeconds } from '../../logic/sharedMedia';
import { cellLook, ErrorCell, LoadingCover } from './CellStates';
import { useThumbnail } from './useThumbnail';

const HAVE_METADATA = 1;
const FIRST_FRAME_FRAGMENT = '#t=0.001';

export const VideoCell = ({
  file,
  onOpen,
}: {
  readonly file: SessionFile;
  readonly onOpen: () => void;
}): ReactElement => {
  const thumbnail = useThumbnail();
  const player = useRef<HTMLVideoElement>(null);
  const [length, setLength] = useState<number | null>(null);
  const { attempt, markReady } = thumbnail;

  const reveal = (element: HTMLVideoElement): void => {
    if (Number.isFinite(element.duration)) {
      setLength(element.duration);
    }
    markReady();
  };

  useEffect(() => {
    const element = player.current;
    if (element !== null && element.readyState >= HAVE_METADATA) {
      if (Number.isFinite(element.duration)) {
        setLength(element.duration);
      }
      markReady();
    }
  }, [attempt, markReady]);

  if (thumbnail.phase === 'failed') {
    return <ErrorCell name={file.name} onRetry={thumbnail.retry} />;
  }
  const lengthWords = length === null ? null : clockOfSeconds(length);
  return (
    <button
      type="button"
      aria-label={lengthWords === null ? `Play ${file.name}` : `Play ${file.name}, ${lengthWords}`}
      onClick={onOpen}
      className={cx(cellLook, 'cursor-zoom-in hover:ring-line-strong')}
    >
      <video
        key={attempt}
        ref={player}
        src={`${fileUrl(file.id)}${FIRST_FRAME_FRAGMENT}`}
        preload="metadata"
        muted
        playsInline
        tabIndex={-1}
        aria-hidden="true"
        onLoadedMetadata={(event) => reveal(event.currentTarget)}
        onError={thumbnail.markFailed}
        className="block size-full object-cover"
      />
      {thumbnail.phase === 'loading' ? (
        <LoadingCover name={file.name} slow={thumbnail.slow} />
      ) : (
        <>
          <span className="absolute top-[45%] left-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-shade pl-0.5 text-fg ring-1 ring-line-strong ring-inset @max-[600px]:size-[30px]">
            <Icon name="play" size={14} className="fill-current" />
          </span>
          {lengthWords === null ? null : (
            <span className="absolute top-1.5 left-1.5 rounded-chip bg-shade px-[5px] py-[3px] font-mono text-micro leading-none text-fg @max-[600px]:top-auto @max-[600px]:right-1 @max-[600px]:bottom-1 @max-[600px]:left-auto">
              {lengthWords}
            </span>
          )}
        </>
      )}
      <span className="absolute inset-x-0 bottom-0 truncate bg-linear-to-b from-transparent to-shade px-[7px] pt-3.5 pb-[5px] text-left font-mono text-[10.5px] leading-[1.2] text-fg @max-[600px]:hidden">
        {file.name}
      </span>
    </button>
  );
};
