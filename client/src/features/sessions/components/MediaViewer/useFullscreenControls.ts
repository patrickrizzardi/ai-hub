import type { RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ViewerAction, ViewerState } from '../../logic/viewer';

const fullscreenNow = (): Element | null =>
  (document as { fullscreenElement?: Element | null }).fullscreenElement ?? null;

const idleAfterMs = 2_000;

export const useFullscreenControls = (
  view: ViewerState['view'] | null,
  content: RefObject<HTMLElement | null>,
  act: (action: ViewerAction) => void,
): { readonly idle: boolean; readonly wake: () => void } => {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const element = content.current;
    if (view === 'full') {
      if (
        element !== null &&
        fullscreenNow() === null &&
        typeof (element as Partial<Element>).requestFullscreen === 'function'
      ) {
        element.requestFullscreen().catch(() => undefined);
      }
      return undefined;
    }
    if (fullscreenNow() !== null) {
      document.exitFullscreen().catch(() => undefined);
    }
    return undefined;
  }, [view, content]);
  useEffect(() => {
    const left = (): void => {
      if (fullscreenNow() === null) {
        act({ type: 'leftFull' });
      }
    };
    document.addEventListener('fullscreenchange', left);
    return (): void => document.removeEventListener('fullscreenchange', left);
  }, [act]);

  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wake = useCallback((): void => {
    if (idleTimer.current !== null) {
      clearTimeout(idleTimer.current);
    }
    setIdle(false);
    idleTimer.current = setTimeout(() => setIdle(true), idleAfterMs);
  }, []);
  useEffect(() => {
    if (view === 'full') {
      wake();
    }
    return (): void => {
      if (idleTimer.current !== null) {
        clearTimeout(idleTimer.current);
        idleTimer.current = null;
      }
      setIdle(false);
    };
  }, [view, wake]);
  return { idle, wake };
};
