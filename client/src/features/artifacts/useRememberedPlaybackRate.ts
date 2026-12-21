import type { Ref, SyntheticEvent } from 'react';
import { useCallback } from 'react';

import { readProofPlaybackRate, writeProofPlaybackRate } from './logic/proofPlaybackRate';

interface RememberedPlaybackRate {
  readonly attachVideo: (video: HTMLVideoElement | null) => void;
  readonly onRateChange: (event: SyntheticEvent<HTMLVideoElement>) => void;
}

export const useRememberedPlaybackRate = (
  videoRef: Ref<HTMLVideoElement> | undefined,
): RememberedPlaybackRate => {
  const attachVideo = useCallback(
    (video: HTMLVideoElement | null): void => {
      if (video !== null) {
        const rate = readProofPlaybackRate();
        video.defaultPlaybackRate = rate;
        video.playbackRate = rate;
      }
      if (typeof videoRef === 'function') videoRef(video);
      else if (videoRef) videoRef.current = video;
    },
    [videoRef],
  );

  const onRateChange = useCallback((event: SyntheticEvent<HTMLVideoElement>): void => {
    const video = event.currentTarget;
    writeProofPlaybackRate(video.playbackRate);
    if (video.defaultPlaybackRate !== video.playbackRate) {
      video.defaultPlaybackRate = video.playbackRate;
    }
  }, []);

  return { attachVideo, onRateChange };
};
