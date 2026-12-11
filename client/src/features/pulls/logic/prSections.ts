export interface PrSection {
  readonly title: 'Summary' | 'Testing';
  readonly markdown: string;
}

const HEADING = /^(#{1,6})\s+(.*)$/u;
const FENCE = /^\s*(```|~~~)/u;

const headingTextOf = (rawText: string): string => {
  const trimmed = rawText.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '#') {
    end -= 1;
  }
  return trimmed.slice(0, end).trimEnd();
};

const sectionTitleOf = (headingText: string): PrSection['title'] | null => {
  const text = headingText.toLowerCase();
  if (text.startsWith('summary')) {
    return 'Summary';
  }
  if (text.startsWith('testing') || text.startsWith('test plan') || text.startsWith('tests')) {
    return 'Testing';
  }
  return null;
};

export const prSectionsOf = (body: string): Array<PrSection> => {
  const sections: Array<PrSection> = [];
  let open: { title: PrSection['title']; level: number; lines: Array<string> } | null = null;
  let insideFence = false;
  const close = (): void => {
    const markdown = open?.lines.join('\n').trim() ?? '';
    if (open !== null && markdown !== '' && !sections.some(({ title }) => title === open?.title)) {
      sections.push({ title: open.title, markdown });
    }
    open = null;
  };
  for (const line of body.split(/\r?\n/u)) {
    if (FENCE.test(line)) {
      insideFence = !insideFence;
    }
    const heading = insideFence ? null : HEADING.exec(line);
    if (heading !== null) {
      const [, hashes = '', rawText = ''] = heading;
      const text = headingTextOf(rawText);
      if (open !== null && hashes.length <= open.level) {
        close();
      }
      const openedTitle: PrSection['title'] | null = open === null ? sectionTitleOf(text) : null;
      if (openedTitle !== null) {
        open = { title: openedTitle, level: hashes.length, lines: [] };
        continue;
      }
    }
    open?.lines.push(line);
  }
  close();
  return (['Summary', 'Testing'] as const).flatMap((title) =>
    sections.filter((section) => section.title === title),
  );
};
