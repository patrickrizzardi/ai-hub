import { PROMPT_TAG_NAMES } from '@shared/utils/promptTags';

interface HubBlock {
  readonly tag: string;
  readonly text: string;
}

export interface SplitMessage {
  readonly typed: string;
  readonly blocks: ReadonlyArray<HubBlock>;
}

const OPEN_TAG = new RegExp(`(?:^|\\n)<(${PROMPT_TAG_NAMES.join('|')})>\\n`, 'g');

const blocksFrom = (text: string, start: number): ReadonlyArray<HubBlock> | null => {
  const blocks: Array<HubBlock> = [];
  let position = start;
  while (position < text.length) {
    const open = /^<([a-z_-]+)>\n/.exec(text.slice(position));
    const tag = open?.[1];
    if (open === null || tag === undefined || !PROMPT_TAG_NAMES.some((name) => name === tag)) {
      return null;
    }
    const bodyStart = position + open[0].length;
    const closeAt = text.indexOf(`\n</${tag}>`, bodyStart - 1);
    if (closeAt === -1) {
      return null;
    }
    blocks.push({ tag, text: text.slice(bodyStart, closeAt) });
    position = closeAt + `\n</${tag}>`.length;
    const gap = /^\s*/.exec(text.slice(position))?.[0] ?? '';
    if (position + gap.length < text.length && gap.length < 2) {
      return null;
    }
    position += gap.length;
  }
  return blocks;
};

export const splitHubBlocks = (text: string): SplitMessage => {
  for (const match of text.matchAll(OPEN_TAG)) {
    const start = match.index + (match[0].startsWith('\n') ? 1 : 0);
    const blocks = blocksFrom(text, start);
    if (blocks !== null && blocks.length > 0) {
      return { typed: text.slice(0, start).trimEnd(), blocks };
    }
  }
  return { typed: text, blocks: [] };
};
