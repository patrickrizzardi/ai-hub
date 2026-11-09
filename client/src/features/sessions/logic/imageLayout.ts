/*
 * How a message's images sit in the chat (docs/mockups/chat-images.html, "In the chat"). Images keep
 * their own shape and are never cropped. One image shows at most `setWidth` wide and `singleHeight`
 * tall. Two or more sit in rows whose heights match and that fill the set's width: two in a row, or
 * one over two when there are three. From five on only four show, and the fourth says how many
 * more there are.
 */

/** The widest a set of images is drawn, in px. */
export const setWidth = 420;
/** The tallest one image alone is drawn, in px. */
export const singleHeight = 360;
/** The space between two images of a set, in px. */
export const tileGap = 4;
/** The most tiles a set shows; the rest are counted on the last tile. */
export const shownTiles = 4;

export interface Sized {
  readonly width: number;
  readonly height: number;
}

/** Width over height; an image whose size is not known is drawn square. */
export const aspectOf = ({ width, height }: Sized): number =>
  width > 0 && height > 0 ? width / height : 1;

export interface SetLayout<Image extends Sized> {
  /** The rows top to bottom, each a few images that share one height. */
  readonly rows: ReadonlyArray<ReadonlyArray<Image>>;
  /** Images not shown, counted on the last tile as "+N"; 0 when every image shows. */
  readonly hidden: number;
}

/** Which images go in which row, and how many are left over for the "+N" tile. */
export const setLayout = <Image extends Sized>(images: ReadonlyArray<Image>): SetLayout<Image> => {
  const [first, second, third, fourth] = images;
  if (first === undefined) {
    return { rows: [], hidden: 0 };
  }
  if (second === undefined) {
    return { rows: [[first]], hidden: 0 };
  }
  if (third === undefined) {
    return { rows: [[first, second]], hidden: 0 };
  }
  if (fourth === undefined) {
    return { rows: [[first], [second, third]], hidden: 0 };
  }
  return {
    rows: [
      [first, second],
      [third, fourth],
    ],
    hidden: images.length - shownTiles,
  };
};

/** The width one image alone is drawn at in a column `available` px wide. */
export const singleWidth = (image: Sized, available = setWidth): number =>
  Math.min(available, setWidth, singleHeight * aspectOf(image));

/**
 * The height a row of images takes when they share one height and fill `width`, with `tileGap`
 * between them; a row of one image alone keeps that image's height at the width it is drawn at.
 */
export const rowHeight = (row: ReadonlyArray<Sized>, width = setWidth): number => {
  const [only] = row;
  if (only === undefined) {
    return 0;
  }
  const ratios = row.reduce((sum, image) => sum + aspectOf(image), 0);
  return (Math.min(width, setWidth) - tileGap * (row.length - 1)) / ratios;
};

/** The height the whole set takes in a column `width` px wide. */
export const setHeight = (images: ReadonlyArray<Sized>, width = setWidth): number => {
  const { rows } = setLayout(images);
  const [only] = images;
  if (images.length === 1 && only !== undefined) {
    return singleWidth(only, width) / aspectOf(only);
  }
  return rows.reduce(
    (sum, row, position) => sum + rowHeight(row, width) + (position > 0 ? tileGap : 0),
    0,
  );
};
