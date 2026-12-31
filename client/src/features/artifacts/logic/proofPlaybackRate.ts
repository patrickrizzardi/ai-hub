import { readStored, writeStored } from '@/lib/usePersistedChoice';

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

export const readProofPlaybackRate = (): number =>
  readStored(storageKey, parseProofPlaybackRate, DEFAULT_PROOF_PLAYBACK_RATE);

export const writeProofPlaybackRate = (rate: number): boolean =>
  writeStored(storageKey, String(rate));
