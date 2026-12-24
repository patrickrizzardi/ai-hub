import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';

import type { SessionImage } from '@shared/validation/SessionImage';

import { cx } from '@/lib/cx';

import { imageUrl } from '../../api/uploads';
import { cellLook, ErrorCell, LoadingCover } from './CellStates';
import { fileName } from './parts';
import { useThumbnail } from './useThumbnail';

export const ImageCell = ({
  image,
  onOpen,
}: {
  readonly image: SessionImage;
  readonly onOpen: () => void;
}): ReactElement => {
  const thumbnail = useThumbnail();
  const picture = useRef<HTMLImageElement>(null);
  const { attempt, markReady } = thumbnail;
  const name = fileName(image.name);

  useEffect(() => {
    const element = picture.current;
    if (element?.complete === true && element.naturalWidth > 0) {
      markReady();
    }
  }, [attempt, markReady]);

  if (thumbnail.phase === 'failed') {
    return <ErrorCell name={name} onRetry={thumbnail.retry} />;
  }
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      onClick={onOpen}
      className={cx(cellLook, 'cursor-zoom-in hover:ring-line-strong')}
    >
      <img
        key={attempt}
        ref={picture}
        src={imageUrl(image.id)}
        alt=""
        loading="lazy"
        onLoad={thumbnail.markReady}
        onError={thumbnail.markFailed}
        className="block size-full object-cover object-top"
      />
      {thumbnail.phase === 'loading' ? <LoadingCover name={name} slow={thumbnail.slow} /> : null}
      <span className="absolute inset-x-0 bottom-0 truncate bg-linear-to-b from-transparent to-shade px-[7px] pt-3.5 pb-[5px] text-left font-mono text-[10.5px] leading-[1.2] text-fg @max-[600px]:hidden">
        {name}
      </span>
    </button>
  );
};
