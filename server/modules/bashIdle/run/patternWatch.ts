import { fileSize, readTextForMatching } from './output';

/*
 * Tells whether a file has come to match the --ok or --fail pattern of a hub-wait. A file that has
 * not changed in size since the last look is not read again (its answer cannot have changed), so a
 * poll of a quiet log costs one stat. --fail is tried before --ok. O(file size, capped by
 * readTextForMatching) per change.
 */
export type PatternOutcome = 'ok' | 'fail' | null;

export interface PatternWatch {
  look: () => PatternOutcome;
}

export const createPatternWatch = (
  path: string | null,
  ok: RegExp | null,
  fail: RegExp | null,
): PatternWatch => {
  let lastSize: number | null = null;
  let lastOutcome: PatternOutcome = null;
  return {
    look: () => {
      if (path === null) return null;
      const size = fileSize(path);
      if (size === lastSize) return lastOutcome;
      lastSize = size;
      const text = readTextForMatching(path);
      if (fail?.test(text) === true) lastOutcome = 'fail';
      else if (ok?.test(text) === true) lastOutcome = 'ok';
      else lastOutcome = null;
      return lastOutcome;
    },
  };
};
