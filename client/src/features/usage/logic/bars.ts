export interface BarPart {
  readonly key: string;
  readonly colour: string;
  readonly value: number;
}

export interface BarColumn {
  readonly key: string;
  readonly axis: string;
  readonly tip: string;
  readonly parts: ReadonlyArray<BarPart>;
  readonly tick?: number | null;
}

export interface BarMarker {
  readonly index: number;
  readonly label: string;
}

export const barMax = (columns: ReadonlyArray<BarColumn>): number =>
  Math.max(
    0,
    ...columns.flatMap((column) => [
      column.parts.reduce((held, part) => held + part.value, 0),
      column.tick ?? 0,
    ]),
  ) || 1;

const AXIS_LABELS = 14;

export const axisEvery = (columns: number): number => Math.max(1, Math.ceil(columns / AXIS_LABELS));

const AXIS_CHAR_PX = 6.4;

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

const SPARK_HEIGHT = 18;

export const sparkHeights = (values: ReadonlyArray<number>): Array<number> => {
  const most = Math.max(Number.EPSILON, ...values);
  return values.map((value) => (value <= 0 ? 2 : Math.max(3, (value / most) * SPARK_HEIGHT)));
};
