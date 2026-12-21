const storageKey = 'hub.proof.playbackRate';

const DEFAULT_PROOF_PLAYBACK_RATE = 1;
const MIN_PROOF_PLAYBACK_RATE = 0.0625;
const MAX_PROOF_PLAYBACK_RATE = 16;

export const parseProofPlaybackRate = (stored: string | null): number => {
  if (stored === null) return DEFAULT_PROOF_PLAYBACK_RATE;
  const rate = Number(stored);
  const usable =
    Number.isFinite(rate) &&
    rate >= MIN_PROOF_PLAYBACK_RATE &&
    rate <= MAX_PROOF_PLAYBACK_RATE &&
    String(rate) === stored;
  return usable ? rate : DEFAULT_PROOF_PLAYBACK_RATE;
};

export const readProofPlaybackRate = (): number => {
  try {
    return parseProofPlaybackRate(window.localStorage.getItem(storageKey));
  } catch {
    return DEFAULT_PROOF_PLAYBACK_RATE;
  }
};

export const writeProofPlaybackRate = (rate: number): boolean => {
  try {
    window.localStorage.setItem(storageKey, String(rate));
    return true;
  } catch {
    return false;
  }
};
