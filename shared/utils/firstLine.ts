export const firstLine = (text: string, { trim }: { trim: boolean }): string => {
  if (!trim) return text.split('\n')[0] ?? text;
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
};
