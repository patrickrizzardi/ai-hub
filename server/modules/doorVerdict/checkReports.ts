import type { CiFacts } from './decide';

export const checksNotPassed = (names: ReadonlyArray<string>, ci: CiFacts): Array<string> =>
  names.filter(
    (name) => !ci.checks.some((check) => check.name === name && check.verdict === 'pass'),
  );

export const checksNotReported = (names: ReadonlyArray<string>, ci: CiFacts): Array<string> =>
  names.filter((name) => !ci.checks.some((check) => check.name === name));
