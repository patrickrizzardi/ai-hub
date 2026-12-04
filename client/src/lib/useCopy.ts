import { useEffect, useRef, useState } from 'react';

import { inBackground } from './background';

export type CopyState = 'idle' | 'copied' | 'failed';

/**
 * Copies `text` to the clipboard on `copy()`. `state` reads "copied" or "failed" for `revertAfterMs`
 * and then goes back to "idle".
 */
export const useCopy = (
  text: string,
  revertAfterMs: number,
): { readonly state: CopyState; readonly copy: () => void } => {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => (): void => clearTimeout(timer.current), []);

  const write = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), revertAfterMs);
  };
  return { state, copy: (): void => inBackground(write()) };
};
