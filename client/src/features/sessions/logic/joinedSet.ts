import type { Part } from './transcript';

/** Images shared one after another are one set, and files one after another one list. */
export const joinedSet = (last: Part, next: Part): Part | null => {
  if (last.kind === 'images' && next.kind === 'images') {
    return { ...last, images: [...last.images, ...next.images] };
  }
  if (last.kind === 'files' && next.kind === 'files') {
    return { ...last, files: [...last.files, ...next.files] };
  }
  return null;
};
