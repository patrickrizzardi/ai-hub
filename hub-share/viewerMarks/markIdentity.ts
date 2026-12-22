import { initialsOf } from './geometry';
import type { ListedMark } from './listParse';

export const isOutside = (mark: Pick<ListedMark, 'source'>): boolean => mark.source === 'external';

export const isGuest = (mark: Pick<ListedMark, 'author'>): boolean => mark.author === 'guest';

export const initialsOfGuestName = (name: string): string =>
  [...name].slice(0, 2).join('').toUpperCase();

export const initialsOfMark = (
  mark: Pick<ListedMark, 'author' | 'authorName' | 'email'>,
): string => {
  if (mark.author === 'guest') {
    return initialsOfGuestName(mark.authorName ?? '');
  }
  if (mark.email !== null) {
    return initialsOf(mark.email);
  }
  return [...(mark.authorName ?? '')].slice(0, 1).join('').toUpperCase();
};
