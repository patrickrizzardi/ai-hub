import type { ReactElement } from 'react';

import type { SessionImage } from '@shared/validation/SessionImage';

import { cx } from '@/lib/cx';

import { imageUrl } from '../api/uploads';
import { aspectOf, setLayout, setWidth, singleHeight, tileGap } from '../logic/imageLayout';
import { useImageViewer } from './ImageViewer';

/** The last part of a path: what an image is called in a label. */
export const baseName = (name: string): string => name.split('/').pop() ?? name;

const tileLook = cx(
  'relative block min-w-0 cursor-zoom-in overflow-hidden rounded-control border-0 bg-surface p-0 ring-1 ring-line ring-inset',
  // a hairline that answers the pointer, drawn over the image
  "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:opacity-0 after:ring-1 after:ring-line-strong after:transition-opacity after:ring-inset after:content-[''] hover:after:opacity-100",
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
  const viewer = useImageViewer();
  const ratio = aspectOf(image);
  return (
    <button
      type="button"
      className={tileLook}
      style={
        single
          ? {
              aspectRatio: `${image.width} / ${image.height}`,
              width: `min(100%, ${setWidth}px, ${Math.round(singleHeight * ratio)}px)`,
            }
          : // the row sets the height; the widths share it out by shape, so none is cropped
            { flex: `${ratio.toFixed(4)} 1 0`, height: '100%' }
      }
      aria-label={
        more > 0 ? `Open ${baseName(image.name)} and ${more} more` : `Open ${baseName(image.name)}`
      }
      onClick={(event) => viewer?.open(image, event.currentTarget)}
    >
      <img
        src={imageUrl(image.id)}
        alt=""
        width={image.width}
        height={image.height}
        loading="lazy"
        decoding="async"
        className="block size-full"
      />
      {more > 0 ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 grid place-items-center bg-veil font-mono text-[18px] leading-none font-semibold text-fg"
        >
          +{more}
        </span>
      ) : null}
    </button>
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
    <div className="font-mono text-meta leading-[1.3] [overflow-wrap:anywhere] text-faint">
      {captionOf(images)}
    </div>
  </div>
);
