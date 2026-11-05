/*
 * The order of a toolchain's versions, newest first, which decides what a plain `node` or `go` runs
 * in a launch that picks several (launch.ts). Every form the catalog takes (definitions/) is
 * numbers joined by dots, then an optional pre-release (`rc1`, `beta2`, `a1`, `b3`), then an
 * optional `+` and a build (python-build-standalone's release tag):
 *
 *   26.13.0   1.27.3   1.20   1.28rc1   1.99.1   3.13.18+20261026   3.14.0a1+20261026
 *
 * Numbers compare as numbers, a missing one as 0 (Go's 1.20 is 1.20.0); a release is newer than
 * any pre-release of it, and pre-releases order a/alpha, b/beta, rc, then by their number; the
 * build breaks a tie, numbers as numbers. A version in no such form counts as older than every one
 * that is, and such versions order by their text, so the order is still total.
 */

const FORM = /^(\d+(?:\.\d+)*)(?:(a|alpha|b|beta|rc)(\d+))?(?:\+([0-9A-Za-z.-]+))?$/;

const PRE_RANK: Record<string, number> = { a: 0, alpha: 0, b: 1, beta: 1, rc: 2 };

interface Parsed {
  numbers: Array<number>;
  // [rank, number], or null for a release
  pre: [number, number] | null;
  build: string;
}

const parse = (version: string): Parsed | null => {
  const match = FORM.exec(version);
  if (match === null) return null;
  const [, numbers = '', tag, number, build = ''] = match;
  return {
    numbers: numbers.split('.').map(Number),
    pre: tag === undefined ? null : [PRE_RANK[tag] ?? 0, Number(number)],
    build,
  };
};

const sign = (difference: number): number => Math.sign(difference);

const compareParsed = (a: Parsed, b: Parsed): number => {
  for (let at = 0; at < Math.max(a.numbers.length, b.numbers.length); at += 1) {
    const step = (a.numbers[at] ?? 0) - (b.numbers[at] ?? 0);
    if (step !== 0) return sign(step);
  }
  if (a.pre === null || b.pre === null) {
    if (a.pre !== b.pre) return a.pre === null ? 1 : -1;
  } else {
    const step = a.pre[0] - b.pre[0] || a.pre[1] - b.pre[1];
    if (step !== 0) return sign(step);
  }
  return sign(a.build.localeCompare(b.build, 'en', { numeric: true }));
};

// Negative when a is older than b, positive when newer, 0 when they are the same version.
export const compareVersions = (a: string, b: string): number => {
  const left = parse(a);
  const right = parse(b);
  if (left !== null && right !== null) return compareParsed(left, right);
  if (left !== null) return 1;
  if (right !== null) return -1;
  return sign(a.localeCompare(b, 'en'));
};

export const newestFirst = (versions: ReadonlyArray<string>): Array<string> =>
  [...versions].sort((a, b) => compareVersions(b, a));
