import { readStored, writeStored } from '@/lib/usePersistedChoice';

import { withRecent } from './emojiSearch';

const STORAGE_KEY = 'hub.recentReactions';

const parseRecent = (stored: string | null): ReadonlyArray<string> => {
  const parsed: unknown = JSON.parse(stored ?? '[]');
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
};

export const readRecent = (): ReadonlyArray<string> => readStored(STORAGE_KEY, parseRecent, []);

export const rememberRecent = (char: string): boolean =>
  writeStored(STORAGE_KEY, JSON.stringify(withRecent(readRecent(), char)));
