import type { RefObject } from 'react';
import { useEffect, useLayoutEffect, useState } from 'react';

import { REDUCED_MOTION_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

interface GifPlayback {
  readonly paused: boolean;
  readonly frozen: boolean;
  readonly toggle: () => void;
}

export const useGifPlayback = ({
  frame,
  picture,
  still,
  loaded,
  animated,
}: {
  readonly frame: RefObject<HTMLElement | null>;
  readonly picture: RefObject<HTMLImageElement | null>;
  readonly still: RefObject<HTMLCanvasElement | null>;
  readonly loaded: boolean;
  readonly animated: boolean;
}): GifPlayback => {
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [onScreen, setOnScreen] = useState(true);
  const paused = chosen ?? reducedMotion;
  const frozen = animated && (paused || !onScreen);

  useEffect(() => {
    const element = frame.current;
    if (!animated || element === null || typeof IntersectionObserver !== 'function') {
      return undefined;
    }
    const watcher = new IntersectionObserver((entries) => {
      const latest = entries.at(-1);
      if (latest !== undefined) {
        setOnScreen(latest.isIntersecting);
      }
    });
    watcher.observe(element);
    return (): void => watcher.disconnect();
  }, [animated, frame]);

  useLayoutEffect(() => {
    const image = picture.current;
    const canvas = still.current;
    if (!frozen || !loaded || image === null || canvas === null) {
      return;
    }
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  }, [frozen, loaded, picture, still]);

  return { paused, frozen, toggle: () => setChosen(!paused) };
};
