import { plural } from '@/lib/words';

export const stagedSummary = (changeCount: number, itemsPhrase: string): string =>
  `${plural(changeCount, 'change')} staged across ${itemsPhrase}`;
