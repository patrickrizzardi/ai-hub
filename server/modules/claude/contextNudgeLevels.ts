export const firstContextNudgeTokens = (levels: ReadonlyArray<number>): number => levels[0] ?? 0;

export const contextNudgeLevelOf = (
  tokens: number,
  levels: ReadonlyArray<number>,
  everyTokens: number,
): number | null => {
  const [first] = levels;
  const last = levels.at(-1);
  if (first === undefined || last === undefined || tokens < first) return null;
  if (tokens < last || everyTokens === 0) {
    return levels.findLast((level) => level <= tokens) ?? null;
  }
  return last + Math.floor((tokens - last) / everyTokens) * everyTokens;
};
