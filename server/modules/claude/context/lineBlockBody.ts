import type { LineContextBlock } from '../../../../shared/validation/ContextBreakdown';

// A block's body: its stored text without a leading `## <title>` line and the blank line after it.
// Blocks stored before the tag became the title begin with that line; the tag now says it, so it
// is dropped when the block is wrapped, and a block stored without it comes through unchanged. Kept
// apart from lineContext.ts, which reads the chart from the database, so the code that only compares
// blocks (libraryNote.ts) loads no models.
export const lineBlockBody = ({ title, text }: LineContextBlock): string => {
  const heading = `## ${title}\n`;
  return text.startsWith(heading) ? text.slice(heading.length).replace(/^\n+/, '') : text;
};
