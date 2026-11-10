/*
 * A citation is a path with an optional line range after it, `server/a.ts:12-30` (or `:12` for one
 * line), the form the recon tool returns and a card's links hold (execution.ts citedPath reads the
 * path out of it). Answers the path and the range, or a null range when the text has none.
 */
export const splitCitation = (text: string): { path: string; range: [number, number] | null } => {
  const match = /^(.+):(\d+)(?:-(\d+))?$/u.exec(text);
  if (match === null) return { path: text, range: null };
  const start = Number(match[2]);
  return {
    path: match[1] ?? text,
    range: [start, match[3] === undefined ? start : Number(match[3])],
  };
};
