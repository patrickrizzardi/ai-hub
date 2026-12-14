import { isHandoffWrapper } from './replacementHandoff';
import { typedByOwner, typedWords } from './transcript';

export interface OwnerWords {
  blocks: Array<string>;
  merged: boolean;
}

export const ownerTypedWords = (
  entry: { origin?: unknown; isCompactSummary?: unknown; isMeta?: unknown; isSidechain?: unknown },
  texts: Array<unknown>,
): OwnerWords | null => {
  if (entry.isMeta === true || entry.isSidechain === true) return null;
  if (!typedByOwner(entry)) return null;
  const words = typedWords(texts);
  return { ...words, blocks: words.blocks.filter((block) => !isHandoffWrapper(block)) };
};
