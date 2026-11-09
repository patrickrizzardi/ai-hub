import { expect, test } from 'bun:test';

import { setHeight, setLayout } from './imageLayout';

const wide = { width: 1440, height: 900 };
const tall = { width: 390, height: 844 };
const square = { width: 1200, height: 1200 };
const many = (count: number): Array<{ width: number; height: number; n: number }> =>
  Array.from({ length: count }, (_, n) => ({ ...wide, n }));

// Bug: a set drops an image, shows a fifth tile past the "+N", counts the hidden ones wrong, or lays three
// images out as one row, so a message's images are missing or mislaid in the chat. Tier: High (layout math).
test.each<{ count: number; rows: Array<number>; hidden: number }>([
  { count: 0, rows: [], hidden: 0 },
  { count: 1, rows: [1], hidden: 0 },
  { count: 2, rows: [2], hidden: 0 },
  { count: 3, rows: [1, 2], hidden: 0 },
  { count: 4, rows: [2, 2], hidden: 0 },
  { count: 5, rows: [2, 2], hidden: 1 },
  { count: 8, rows: [2, 2], hidden: 4 },
])('$count images sit in rows of $rows with $hidden hidden', ({ count, rows, hidden }) => {
  const layout = setLayout(many(count));
  expect(layout.rows.map((row) => row.length)).toEqual(rows);
  expect(layout.hidden).toBe(hidden);
  // the images shown are the first ones, in order
  expect(layout.rows.flat().map((image) => image.n)).toEqual(
    many(count)
      .slice(0, 4)
      .map((image) => image.n),
  );
});

// Bug: one image is drawn past its 420 × 360 box, a tall screenshot fills the column's height, a row of
// two does not share one height, or an image with no known size divides by zero and breaks the
// stream's height estimate. Tier: High (layout math).
test.each([
  { name: 'one wide image is 420 wide', images: [wide], width: 420, height: 262.5 },
  { name: 'one tall image is held to 360 tall', images: [tall], width: 420, height: 360 },
  { name: 'one square image is held to 360', images: [square], width: 420, height: 360 },
  { name: 'a narrow column narrows one image', images: [wide], width: 200, height: 125 },
  {
    name: 'two share the height that fills the width',
    images: [wide, square],
    width: 420,
    height: 416 / (1.6 + 1),
  },
  {
    name: 'three put the first over the other two',
    images: [wide, wide, wide],
    width: 420,
    height: 420 / 1.6 + 4 + 416 / 3.2,
  },
  {
    name: 'an image of unknown size is drawn square',
    images: [{ width: 0, height: 0 }],
    width: 420,
    height: 360,
  },
])('$name', ({ images, width, height }) => {
  expect(setHeight(images, width)).toBeCloseTo(height, 5);
});
