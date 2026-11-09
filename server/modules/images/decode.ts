import { IMAGE_MAX_BYTES } from '../../../shared/validation/SessionImage';
import type { ImageMime } from '../../../shared/validation/SessionImage';
import { ImageError } from './errors';

/*
 * What an image's bytes really are, read by Bun.Image (built into the pinned Bun, no dependency):
 * its type from the bytes themselves, never from a file name or a type someone announced, and its
 * size. The image is then decoded whole, since a header can be right over a body that is not: the
 * CLI forwards such an image to the model untouched, and an image the API cannot decode fails every
 * later turn of the session that holds it (`git log --grep=chunked`). Any failure refuses it.
 * At most DECODES_AT_ONCE decodes run at a time.
 *
 * PNG, JPEG, GIF and WebP only, so never SVG, and never another format Bun.Image reads (BMP, TIFF,
 * HEIC, AVIF). An image over MAX_PIXELS is refused from its header, before any pixel is decoded, so
 * a small file that claims a huge canvas costs nothing; the CLI shrinks what the model gets to
 * about 2000 px on its long side anyway. A GIF is checked by its first frame, the one Bun.Image
 * decodes.
 */

// 50 megapixels: past any screenshot or phone photo, and a decode of at most 200 MB.
export const MAX_PIXELS = 50_000_000;

const MIMES: Readonly<Partial<Record<Bun.Image.Format, ImageMime>>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

// How many images the hub decodes at once; the rest wait their turn. A decode holds the whole
// image in memory, up to MAX_PIXELS x 4 bytes.
export const DECODES_AT_ONCE = 2;

let decoding = 0;
const waiting: Array<() => void> = [];

const decodeSlot = async <T>(work: () => Promise<T>): Promise<T> => {
  if (decoding >= DECODES_AT_ONCE) {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  } else {
    decoding += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) decoding -= 1;
    else next();
  }
};

export interface Inspected {
  mime: ImageMime;
  width: number;
  height: number;
}

const NOT_AN_IMAGE = 'This file is not a PNG, JPEG, GIF or WebP image the hub can read.';

// The image's real type and size once it has decoded whole; an ImageError (invalid) otherwise,
// whose message says why to whoever sent it.
export const inspectImage = async (bytes: Uint8Array): Promise<Inspected> => {
  if (bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) {
    throw new ImageError('An image can be at most 10 MB.', 'invalid');
  }
  const meta = await new Bun.Image(bytes, { maxPixels: MAX_PIXELS })
    .metadata()
    .catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'ERR_IMAGE_TOO_MANY_PIXELS') {
        throw new ImageError('This image has too many pixels: at most 50 megapixels.', 'invalid');
      }
      throw new ImageError(NOT_AN_IMAGE, 'invalid');
    });
  const mime = MIMES[meta.format];
  if (mime === undefined) throw new ImageError(NOT_AN_IMAGE, 'invalid');
  try {
    // a resize reads every pixel; the 1 x 1 result is thrown away
    await decodeSlot(async () =>
      new Bun.Image(bytes, { maxPixels: MAX_PIXELS }).resize(1, 1).png().bytes(),
    );
  } catch {
    throw new ImageError('This image is damaged: the hub could not read it whole.', 'invalid');
  }
  return { mime, width: meta.width, height: meta.height };
};
