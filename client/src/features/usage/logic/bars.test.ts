import { expect, test } from 'bun:test';

import type { BarColumn } from './bars';
import { axisEvery, axisLabelled, barMax, sparkHeights } from './bars';

const column = (values: ReadonlyArray<number>, tick?: number | null): BarColumn => ({
  key: 'c',
  axis: '',
  tip: '',
  parts: values.map((value, index) => ({ key: String(index), colour: 'bg-acc', value })),
  ...(tick === undefined ? {} : { tick }),
});

test('High: the scale is the tallest stack or tick, and 1 when everything is 0 (bug: a tick for the same day a week earlier taller than any stack is drawn off the top of the chart, or a chart of all zeros divides by 0 and draws NaN heights)', () => {
  expect(barMax([column([2, 3]), column([1], 9)])).toBe(9);
  expect(barMax([column([2, 3]), column([1], null)])).toBe(5);
  expect(barMax([column([0], 0), column([])])).toBe(1);
  expect(barMax([])).toBe(1);
});

test.each<[number, number]>([
  [0, 1],
  [4, 1],
  [14, 1],
  [15, 2],
  [26, 2],
  [200, 15],
])(
  'High: %i columns carry a label every %i (bug: a long range labels every day and the labels overlap, or a short one labels none)',
  (columns, every) => {
    expect(axisEvery(columns)).toBe(every);
  },
);

test.each<[string, number, number, number, Array<number>]>([
  ['not measured yet, the count rule alone', 11, 0, 5, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]],
  [
    'a wide chart labels what the count rule allows',
    11,
    800,
    5,
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  ],
  ['a phone drops labels until they clear each other and the edge', 11, 330, 5, [0, 2, 4, 6, 8]],
  ['a one-column chart labels its column', 1, 330, 5, [0]],
])(
  'High: %s (bug: on a phone the day labels of a chart ("Mo 10") are wider than their columns, run together and the last one is cut off by the screen\'s edge)',
  (_name, count, width, chars, labelled) => {
    const on = axisLabelled(count, width, chars);
    expect(Array.from({ length: count }, (_, index) => index).filter(on)).toEqual(labelled);
  },
);

test('High: a small chart is 18px at its tallest, at least 3px for some and 2px for none (bug: a week with some findings draws no taller than a week with none, or the tallest bar is not 18px)', () => {
  expect(sparkHeights([0, 1, 5])).toEqual([2, 3.6, 18]);
  expect(sparkHeights([0, 0])).toEqual([2, 2]);
  expect(sparkHeights([1, 100])[0]).toBe(3);
  expect(sparkHeights([0.2, 0.4])).toEqual([9, 18]);
});
