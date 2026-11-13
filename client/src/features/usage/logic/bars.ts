/*
 * What a bar chart is drawn from (docs/mockups/usage.html, `bars`): columns, each a stack of coloured
 * parts with an optional tick for the same bucket a week earlier, and the scale they share. The
 * component is components/BarChart.tsx. A chart can also carry markers: a dashed line at the left of
 * a column with a label, for a change that happened in that bucket.
 */

export interface BarPart {
  readonly key: string;
  /** A Tailwind background class: the part's colour. */
  readonly colour: string;
  readonly value: number;
}

export interface BarColumn {
  readonly key: string;
  /** Under the column (every few columns when there are many). */
  readonly axis: string;
  /** What the column holds, in words: its tooltip and, when focusable, its name. */
  readonly tip: string;
  readonly parts: ReadonlyArray<BarPart>;
  /** The same bucket a week earlier, drawn as a tick across the column; null or absent for none. */
  readonly tick?: number | null;
}

/** A dashed line down the chart at the left edge of a column, with a word at its top (a rule changed here). */
export interface BarMarker {
  /** The index of the column the line sits at the left edge of. */
  readonly index: number;
  readonly label: string;
}

/** The height every column is measured against: the tallest stack or tick; 1 when everything is 0. */
export const barMax = (columns: ReadonlyArray<BarColumn>): number =>
  Math.max(
    0,
    ...columns.flatMap((column) => [
      column.parts.reduce((held, part) => held + part.value, 0),
      column.tick ?? 0,
    ]),
  ) || 1;

/** The most columns that carry an axis label; past this many the labels thin out. */
const AXIS_LABELS = 14;

/** Every how many columns the axis carries a label (the first is always labelled). */
export const axisEvery = (columns: number): number => Math.max(1, Math.ceil(columns / AXIS_LABELS));

/** What a character of the axis (10.5px, mono) is wide, in pixels. */
const AXIS_CHAR_PX = 6.4;

/**
 * Which columns carry an axis label. The count rule (`axisEvery`) holds at any width; once the
 * axis's width in pixels is known, labels also thin out until the widest one fits in the room
 * between two of them, and the last one is dropped where it would run past the chart's edge, so
 * on a phone the labels neither run together nor clip. `width` 0 means not measured yet.
 */
export const axisLabelled = (
  count: number,
  width: number,
  widestChars: number,
): ((index: number) => boolean) => {
  const every = axisEvery(count);
  if (width <= 0 || count === 0) {
    return (index) => index % every === 0;
  }
  const pitch = width / count;
  const label = widestChars * AXIS_CHAR_PX + 8;
  const step = Math.max(every, Math.ceil(label / pitch));
  return (index) => index % step === 0 && (index + 0.5) * pitch + label / 2 <= width;
};

/** The tallest a small chart's bar is, in pixels. */
const SPARK_HEIGHT = 18;

/**
 * The heights in pixels of a small chart's bars (a finding's four weeks, an agent's days): the
 * tallest is 18px, a bar with some is at least 3px, one with none 2px.
 */
export const sparkHeights = (values: ReadonlyArray<number>): Array<number> => {
  const most = Math.max(Number.EPSILON, ...values);
  return values.map((value) => (value <= 0 ? 2 : Math.max(3, (value / most) * SPARK_HEIGHT)));
};
