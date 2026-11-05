import { describe, expect, test } from 'bun:test';
import { compareVersions, newestFirst } from './versionOrder';

/*
 * The order a launch's plain program names follow (versionOrder.ts). High tier: it is a parser,
 * and its answer decides which install `node` or `go` runs for every agent of a project that picks
 * several versions.
 */

describe('the order of versions', () => {
  /*
   * Bug caught, one per row: versions compared as text (1.9 after 1.10, 26.9.0 after 26.13.0); a
   * missing number not read as 0 (Go's 1.20 against 1.20.0); a pre-release counted newer than its
   * release (1.28rc1 above 1.28, since its text is longer); pre-releases out of order (beta after
   * rc, alpha after beta); the build tag of a Python version ignored, or put ahead of its CPython
   * version; a version in no known form put ahead of real ones.
   */
  test.each<[string, string, number]>([
    ['1.10', '1.9', 1],
    ['26.13.0', '26.9.0', 1],
    ['1.20', '1.20.0', 0],
    ['1.28', '1.28rc1', 1],
    ['1.28rc2', '1.28beta1', 1],
    ['1.28beta1', '1.27.9', 1],
    ['3.14.0a1+20261026', '3.14.0b1+20261026', -1],
    ['3.13.18+20261026', '3.13.18+20260901', 1],
    ['3.13.18+20261026', '3.13.9+20261126', 1],
    ['nightly', '1.0.0', -1],
  ])('%s against %s', (a, b, expected) => {
    expect([compareVersions(a, b), compareVersions(b, a)]).toEqual([
      expected,
      expected === 0 ? 0 : -expected,
    ]);
  });

  // Bug caught: the sort run oldest first, so the plain name runs the oldest version picked.
  test('newest first', () => {
    expect(newestFirst(['22.11.0', '26.13.0', '24.0.0'])).toEqual(['26.13.0', '24.0.0', '22.11.0']);
  });
});
