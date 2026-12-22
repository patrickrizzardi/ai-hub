import { withRecent } from './emojiSearch';

const STORAGE_KEY = 'hub.recentReactions';

export const readRecent = (): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
};

export const rememberRecent = (char: string): boolean => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(withRecent(readRecent(), char)));
    return true;
  } catch {
    return false;
  }
};
