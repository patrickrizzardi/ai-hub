import { useState } from 'react';

/**
 * The session the page opens on when none is picked in the address: the newest one the first time
 * there is one, then that same session for as long as the page lives. Following `newest` on every
 * render moved the owner's open chat, with its half-typed message, whenever another session got
 * activity and the list re-sorted.
 * O(1) time and memory per render.
 */
export const useStickyDefault = (newestId: string | null): string | null => {
  const [pinned, setPinned] = useState<string | null>(null);
  if (pinned === null && newestId !== null) {
    setPinned(newestId);
  }
  return pinned ?? newestId;
};
