import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';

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

/** Runs the reporter the way a frame does, in a DOM of its own whose parent is the test. */
const runReporter = (): {
  readonly page: Window;
  readonly metrics: () => ReadonlyArray<unknown>;
  readonly watched: () => ReadonlyArray<unknown>;
} => {
  const page = new Window({ url: 'http://localhost/' });
  const posted: unknown[] = [];
  const watchedRoots: unknown[] = [];
  // the reporter posts to window.parent; the test is that parent
  Object.defineProperty(page, 'parent', {
    value: { postMessage: (data: unknown) => posted.push(data) },
  });
  Object.defineProperty(page, 'ResizeObserver', {
    value: class {
      public observe = (target: unknown): number => watchedRoots.push(target);
      public disconnect = (): void => undefined;
    },
  });
  Object.defineProperty(page, 'requestAnimationFrame', {
    value: (callback: FrameRequestCallback): number => {
      callback(0);
      return 0;
    },
  });
  const script = /<script>([\s\S]*)<\/script>/.exec(guardArtifactHtml('<p>hi</p>'))?.[1];
  if (script === undefined) {
    throw new Error('the guarded page has no reporter script');
  }
  page.eval(script);
  return {
    page,
    metrics: () => posted.filter((data) => (data as { type?: string }).type === 'metrics'),
    watched: () => watchedRoots,
  };
};

// Bug: a self-rendering page (its script ends with document.open(); document.write(html);
// document.close()) lost the reporter, so its frame never reported a size and stayed at the probe
// height. Tier: High (the frame's height is how the page is shown at all).
test('a page that rewrites itself with document.open() still gets its size reported', async () => {
  const { page, metrics, watched } = runReporter();
  const rootBefore = page.document.documentElement;
  page.document.open();
  page.document.write('<!doctype html><html><body><div>rendered by script</div></body></html>');
  page.document.close();
  await page.happyDOM.waitUntilComplete();
  // what a browser that follows the HTML spec does to the page's window and document on open()
  page.dispatchEvent(new page.Event('load'));
  expect(metrics().length).toBeGreaterThan(0);
  expect(watched().includes(page.document.documentElement)).toBe(true);
  expect(page.document.documentElement).not.toBe(rootBefore);
});

// Bug: the page's one load-time size report was lost, and the page never sent another, so its frame
// stayed at the probe height. Tier: High (the frame's height is how any HTML page is shown).
test('the reporter answers the hub asking for the size with the page size', async () => {
  const { page, metrics } = runReporter();
  await page.happyDOM.waitUntilComplete();
  const before = metrics().length;
  page.dispatchEvent(
    new page.MessageEvent('message', { data: { type: 'measure' }, source: page.parent }),
  );
  expect(metrics().length).toBe(before + 1);
});

test('the reporter ignores a request that does not come from the hub', async () => {
  const { page, metrics } = runReporter();
  await page.happyDOM.waitUntilComplete();
  const before = metrics().length;
  page.dispatchEvent(new page.MessageEvent('message', { data: { type: 'measure' }, source: page }));
  expect(metrics().length).toBe(before);
});
