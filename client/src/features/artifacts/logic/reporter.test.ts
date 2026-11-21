import { expect, test } from 'bun:test';

import { ARTIFACT_CSP, guardArtifactHtml } from './reporter';

const policy = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;

// Bug: agent script runs before the policy, or the guard is dropped for a page with no <head>.
// Tier: High (untrusted input, security).
test('goes first in an existing head', () => {
  const guarded = guardArtifactHtml(
    '<!doctype html><html><head><title>x</title><script>evil()</script></head><body></body></html>',
  );
  expect(guarded.indexOf(policy)).toBe(guarded.indexOf('<head>') + '<head>'.length);
  expect(guarded.indexOf(policy)).toBeLessThan(guarded.indexOf('evil()'));
  expect(guarded.indexOf('<script>')).toBeLessThan(guarded.indexOf('evil()'));
});

test('makes a head after the html tag, and after the doctype for a bare fragment', () => {
  const withHtml = guardArtifactHtml('<html lang="en"><body>hi</body></html>');
  expect(withHtml.startsWith('<html lang="en"><head>' + policy)).toBe(true);
  const fragment = guardArtifactHtml('<!DOCTYPE html><p>hi</p><script>evil()</script>');
  expect(fragment.startsWith('<!DOCTYPE html><head>' + policy)).toBe(true);
  expect(fragment.indexOf(policy)).toBeLessThan(fragment.indexOf('evil()'));
  expect(guardArtifactHtml('<p>hi</p>').startsWith('<head>' + policy)).toBe(true);
});

test('the policy closes the network and never allows a form or a frame', () => {
  expect(ARTIFACT_CSP).toContain("connect-src 'none'");
  expect(ARTIFACT_CSP).toContain("form-action 'none'");
  expect(ARTIFACT_CSP).toContain("frame-src 'none'");
  expect(ARTIFACT_CSP).toContain("base-uri 'none'");
  expect(ARTIFACT_CSP).toContain("default-src 'none'");
});
