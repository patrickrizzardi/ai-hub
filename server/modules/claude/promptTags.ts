export const stripTrailingBlock = (
  text: string,
  open: string,
  close: string,
): { rest: string; stripped: boolean } => {
  const start = text.lastIndexOf(`\n\n${open}\n\n`);
  if (start === -1 || !text.endsWith(`\n\n${close}`)) return { rest: text, stripped: false };
  return { rest: text.slice(0, start), stripped: true };
};
