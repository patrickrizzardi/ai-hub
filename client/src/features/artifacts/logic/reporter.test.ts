import { expect, test } from 'bun:test';

import { ARTIFACT_CSP, guardArtifactHtml } from './reporter';

const policy = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`;

// Bug: agent script runs before the policy, or the guard is dropped for a page with no <head>.
// Tier: High (untrusted input, security).
test('goes first in the page, after a leading doctype only', () => {
  const guarded = guardArtifactHtml(
    '<!doctype html><html><head><title>x</title><script>evil()</script></head><body></body></html>',
  );
  expect(guarded.startsWith('<!doctype html>' + policy)).toBe(true);
  expect(guardArtifactHtml('<html lang="en"><body>hi</body></html>').startsWith(policy)).toBe(true);
  expect(guardArtifactHtml('<p>hi</p>').startsWith(policy)).toBe(true);
});

test('agent script or a <head> in a comment before the real head cannot get ahead of it', () => {
  const scriptFirst = guardArtifactHtml('<script>evil()</script><html><head></head></html>');
  expect(scriptFirst.startsWith(policy)).toBe(true);
  const commentFirst = guardArtifactHtml(
    '<!-- <head> --><html><head></head><script>evil()</script>',
  );
  expect(commentFirst.startsWith(policy)).toBe(true);
});

test('the policy closes the network and never allows a form or a frame', () => {
  expect(ARTIFACT_CSP).toContain("connect-src 'none'");
  expect(ARTIFACT_CSP).toContain("form-action 'none'");
  expect(ARTIFACT_CSP).toContain("frame-src 'none'");
  expect(ARTIFACT_CSP).toContain("base-uri 'none'");
  expect(ARTIFACT_CSP).toContain("default-src 'none'");
});

// Bug: a page scrolls or shows a scrollbar inside its frame, which is as tall as the page; or the
// wheel never reaches the canvas. Tier: Medium (what the card's exit test checks).
test('the page never scrolls inside its frame, whatever its own css says', () => {
  const guarded = guardArtifactHtml('<p>hi</p>');
  expect(guarded).toContain('html{overflow:hidden !important}');
  // after the policy, before the reporter and everything the agent wrote
  expect(guarded.indexOf('overflow:hidden')).toBeGreaterThan(guarded.indexOf(policy));
  expect(guarded.indexOf('overflow:hidden')).toBeLessThan(guarded.indexOf('<script>'));
});

test('the reporter forwards the wheel and reports the whole page, with no scroll offsets', () => {
  const guarded = guardArtifactHtml('<p>hi</p>');
  // the script's quotes are whatever the build wrote
  expect(guarded).toMatch(/type: ["']wheel["']/);
  expect(guarded).toMatch(/type: ["']metrics["']/);
  expect(guarded).not.toContain('scrollX');
  expect(guarded).not.toContain('scrollBy');
});

// Bug: the first size is the page as it is while parsing, as tall as the frame, so Fit all fits too
// little. Tier: Medium.
test('the reporter sends no size before the page has loaded', () => {
  expect(guardArtifactHtml('<p>hi</p>')).toMatch(/readyState\s*!==\s*["']complete["']/);
});
