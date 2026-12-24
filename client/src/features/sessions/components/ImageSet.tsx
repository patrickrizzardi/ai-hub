import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { SessionImage } from '@shared/validation/SessionImage';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { imageUrl } from '../api/uploads';
import { aspectOf, setLayout, setWidth, singleHeight, tileGap } from '../logic/imageLayout';
import { formatBytes } from '../logic/upload';
import { useMediaViewer } from './MediaViewer/Provider';
import { MediaFailure, MediaLoading, mediaBoxLook, RetryButton, useSlowLoad } from './MediaBox';
import { useGifPlayback } from './useGifPlayback';

/** The last part of a path: what an image is called in a label. */
export const baseName = (name: string): string => name.split('/').pop() ?? name;

const openLook = cx(
  'relative block size-full cursor-zoom-in border-0 bg-transparent p-0',
  "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:opacity-0 after:ring-1 after:ring-line-strong after:transition-opacity after:ring-inset after:content-[''] hover:after:opacity-100",
);

const overlayLook = 'absolute z-10 bg-shade text-fg';

type Phase = 'loading' | 'ready' | 'failed';

const GifControls = ({
  name,
  playback,
}: {
  readonly name: string;
  readonly playback: ReturnType<typeof useGifPlayback>;
}): ReactElement => (
  <>
    <span
      aria-hidden="true"
      className={cx(
        overlayLook,
        'top-2 left-2 rounded-chip px-[5px] py-[3px] font-mono text-micro leading-none font-semibold',
      )}
    >
      GIF
    </span>
    <button
      type="button"
      aria-label={`${playback.paused ? 'Play' : 'Pause'} ${name}`}
      onClick={playback.toggle}
      className={cx(
        overlayLook,
        'bottom-2 left-2 grid size-8 place-items-center rounded-control ring-1 ring-line-strong ring-inset focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc',
      )}
    >
      <Icon name={playback.paused ? 'play' : 'pause'} size={14} />
    </button>
  </>
);

const Tile = ({
  image,
  more,
  single,
}: {
  readonly image: SessionImage;
  /** Images past this tile that the set does not show, counted on it as "+N". */
  readonly more: number;
  readonly single: boolean;
}): ReactElement => {
  const viewer = useMediaViewer();
  const ratio = aspectOf(image);
  const name = baseName(image.name);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const slow = useSlowLoad(phase === 'loading');
  const frame = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const animated = image.mime === 'image/gif';
  const playback = useGifPlayback({
    frame,
    picture,
    still,
    loaded: phase === 'ready',
    animated,
  });

  useEffect(() => {
    const element = picture.current;
    if (element?.complete === true && element.naturalWidth > 0) {
      setPhase('ready');
    }
  }, [attempt]);

  return (
    <div
      ref={frame}
      className={cx(mediaBoxLook, 'min-w-0')}
      style={
        single
          ? {
              aspectRatio: `${image.width} / ${image.height}`,
              width: `min(100%, ${setWidth}px, ${Math.round(singleHeight * ratio)}px)`,
            }
          : // the row sets the height; the widths share it out by shape, so none is cropped
            { flex: `${ratio.toFixed(4)} 1 0`, height: '100%' }
      }
    >
      {phase === 'failed' ? (
        <MediaFailure words={`Couldn't load ${name}.`}>
          <RetryButton
            onRetry={() => {
              setPhase('loading');
              setAttempt(attempt + 1);
            }}
          />
        </MediaFailure>
      ) : (
        <>
          <button
            type="button"
            className={openLook}
            aria-label={more > 0 ? `Open ${name} and ${more} more` : `Open ${name}`}
            onClick={(event) => viewer?.open(image, event.currentTarget)}
          >
            <img
              key={attempt}
              ref={picture}
              src={imageUrl(image.id)}
              alt=""
              width={image.width}
              height={image.height}
              loading="lazy"
              decoding="async"
              onLoad={() => setPhase('ready')}
              onError={() => setPhase('failed')}
              className={cx('block size-full', playback.frozen && 'invisible')}
            />
            {animated ? (
              <canvas
                ref={still}
                aria-hidden="true"
                width={image.width}
                height={image.height}
                className={cx('absolute inset-0 size-full', !playback.frozen && 'hidden')}
              />
            ) : null}
            {more > 0 ? (
              <span
                aria-hidden="true"
                className="absolute inset-0 grid place-items-center bg-veil font-mono text-[18px] leading-none font-semibold text-fg"
              >
                +{more}
              </span>
            ) : null}
          </button>
          {phase === 'loading' && slow ? (
            <MediaLoading words={`Loading ${name} · ${formatBytes(image.bytes)}`} />
          ) : null}
          {animated && phase === 'ready' ? <GifControls name={name} playback={playback} /> : null}
        </>
      )}
    </div>
  );
};

/**
 * A message's images as the chat shows them: never cropped, one alone at up to 420 × 360, two or
 * more in rows of matching height that fill 420px, the fourth tile counting any past it. A click
 * opens the session's viewer at that image.
 */
export const ImageSet = ({
  images,
  align = 'start',
}: {
  readonly images: ReadonlyArray<SessionImage>;
  /** `end` for your images, which sit at the right of your bubble. */
  readonly align?: 'start' | 'end';
}): ReactElement => {
  const { rows, hidden } = setLayout(images);
  return (
    <div
      className={cx(
        '@container grid w-full max-w-[420px] gap-1',
        align === 'end' ? 'justify-self-end' : 'justify-self-start',
      )}
    >
      {rows.map((row, rowAt) => (
        <div
          key={row[0]?.id ?? rowAt}
          className="flex gap-1"
          // a row is as tall as its images are at one shared height across the set's width: set
          // here, since a flex row of aspect-ratio items does not reliably grow to hold them
          style={
            images.length === 1
              ? undefined
              : {
                  height: `calc((100cqw - ${tileGap * (row.length - 1)}px) / ${row
                    .reduce((sum, image) => sum + aspectOf(image), 0)
                    .toFixed(4)})`,
                }
          }
        >
          {row.map((image, at) => (
            <Tile
              key={image.id}
              image={image}
              single={images.length === 1}
              more={rowAt === rows.length - 1 && at === row.length - 1 ? hidden : 0}
            />
          ))}
        </div>
      ))}
    </div>
  );
};

/**
 * What an agent's images are captioned with: the path it saved one at with its size, or how many
 * it shared and the folder they share.
 */
export const captionOf = (images: ReadonlyArray<SessionImage>): string => {
  const [only] = images;
  if (images.length === 1 && only !== undefined) {
    return `${only.path ?? only.name} · ${only.width} × ${only.height}`;
  }
  const folders = new Set(
    images.map((image) => {
      const path = image.path ?? '';
      return path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    }),
  );
  const [folder] = folders;
  return folders.size === 1 && folder !== undefined && folder !== ''
    ? `${images.length} images in ${folder}`
    : `${images.length} images`;
};

/** An agent's images in its turn, with the path they were saved at under them. */
export const AgentImages = ({
  images,
}: {
  readonly images: ReadonlyArray<SessionImage>;
}): ReactElement => (
  <div className="grid min-w-0 gap-1.5 pl-6 max-sm:pl-0">
    <ImageSet images={images} />
    <div className="font-mono text-meta leading-[1.3] [overflow-wrap:anywhere] text-dim">
      {captionOf(images)}
    </div>
  </div>
);
