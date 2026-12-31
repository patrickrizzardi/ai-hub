export interface CutText {
  readonly text: string;
  readonly cut: boolean;
}

export const cutCodePoints = (text: string, max: number): CutText => {
  const codePoints = Array.from(text);
  return codePoints.length <= max
    ? { text, cut: false }
    : { text: codePoints.slice(0, max).join(''), cut: true };
};
