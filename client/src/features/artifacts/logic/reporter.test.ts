import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { ARTIFACT_CSP } from '@shared/validation/ArtifactCsp';

import { guardArtifactHtml } from './reporter';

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

/** Runs the reporter the way a frame does, in a DOM of its own whose parent is the test. */
const runReporter = (): {
  readonly page: Window;
  readonly scrolls: () => ReadonlyArray<unknown>;
  readonly posts: () => ReadonlyArray<unknown>;
  readonly tell: (message: unknown) => void;
} => {
  const page = new Window({ url: 'http://localhost/' });
  const posted: unknown[] = [];
  // the reporter posts to window.parent; the test is that parent
  Object.defineProperty(page, 'parent', {
    value: { postMessage: (data: unknown) => posted.push(data) },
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
    scrolls: () => posted.filter((data) => (data as { type?: string }).type === 'scroll'),
    posts: () => posted,
    tell: (message) =>
      page.dispatchEvent(
        Object.assign(new page.Event('message'), { data: message, source: page.parent }),
      ),
  };
};

test('the reporter sends the scroll position and no page size', () => {
  const { scrolls } = runReporter();
  expect(scrolls()).toEqual([{ type: 'scroll', scrollX: 0, scrollY: 0 }]);
  const guarded = guardArtifactHtml('<p>hi</p>');
  expect(guarded).not.toMatch(/type: ["']metrics["']/);
  expect(guarded).not.toMatch(/type: ["']wheel["']/);
});

// Bug: a self-rendering page (its script ends with document.open(); document.write(html);
// document.close()) lost the reporter's scroll listeners, so a mark drawn after the page scrolled
// landed at the wrong place on the page. Tier: High (a mark's position is how the owner's feedback
// is read).
test('a page that rewrites itself with document.open() still reports its scroll', async () => {
  const { page, scrolls } = runReporter();
  const before = scrolls().length;
  page.document.open();
  page.document.write('<!doctype html><html><body><div>rendered by script</div></body></html>');
  page.document.close();
  await page.happyDOM.waitUntilComplete();
  // what a browser that follows the HTML spec does to the page's window and document on open()
  page.dispatchEvent(new page.Event('scroll'));
  expect(scrolls().length).toBeGreaterThan(before);
});

// Bug: the page is not asked where a mark's element is now, so a centred page that moves leaves the
// mark behind. Tier: High (a mark's place is how the owner's feedback is read).
test('a watched element is found by selector and text, and reported with its top-left', () => {
  const { page, posts, tell } = runReporter();
  Object.defineProperty(page.document.documentElement, 'clientWidth', { value: 1280 });
  page.document.body.innerHTML =
    '<h2 class="ph">Other</h2><h2 class="ph">Insights</h2><p class="ph">Insights</p>';
  tell({
    type: 'watch',
    marks: [
      { id: 7, selector: 'h2.ph', snippet: 'Insights' },
      { id: 8, selector: 'h2.ph', snippet: 'Gone' },
      { id: 9, selector: 'h2..bad', snippet: 'Insights' },
    ],
  });
  const answers = posts().filter((data) => (data as { type?: string }).type === 'anchors');
  expect(answers).toEqual([{ type: 'anchors', found: [{ id: 7, x: 0, y: 0 }] }]);
});

test('the page says nothing about anchors until it is asked to watch', () => {
  const { posts } = runReporter();
  expect(posts().some((data) => (data as { type?: string }).type === 'anchors')).toBe(false);
});

test('a frame that is not laid out (display: none) reports no anchors, so no mark jumps to the corner', () => {
  const { page, posts, tell } = runReporter();
  page.document.body.innerHTML = '<h2 class="ph">Insights</h2>';
  tell({ type: 'watch', marks: [{ id: 7, selector: 'h2.ph', snippet: 'Insights' }] });
  expect(posts().some((data) => (data as { type?: string }).type === 'anchors')).toBe(false);
});

// Bug: a mark on an empty area of an html frame lands on the html element, whose text includes the
// injected reporter script, so the "Points at" snippet (sent to agents) was script source.
// Tier: Medium (what the owner's feedback says it points at).
test('a point on the empty page reports the page text, never the reporter script', () => {
  const { page, posts, tell } = runReporter();
  const injected = page.document.createElement('script');
  injected.setAttribute('type', 'text/plain');
  injected.textContent = 'const hub = window.parent; hub.postMessage({ type: "scroll" }, "*");';
  page.document.head.append(injected);
  page.document.body.innerHTML = '<style>p { color: red }</style><p>Pricing plans</p>';
  Object.defineProperty(page.document, 'elementFromPoint', {
    value: () => page.document.documentElement,
  });
  tell({ type: 'elementAt', x: 5, y: 5, id: 1 });
  const answer = posts().find((data) => (data as { type?: string }).type === 'element') as {
    snippet: string;
  };
  expect(answer.snippet).toBe('Pricing plans');
});

test('a mark on the empty page is found again by its own snippet', () => {
  const { page, posts, tell } = runReporter();
  const injected = page.document.createElement('script');
  injected.setAttribute('type', 'text/plain');
  injected.textContent = 'const hub = window.parent;';
  page.document.head.append(injected);
  page.document.body.innerHTML = '<p>Pricing plans</p>';
  Object.defineProperty(page.document.documentElement, 'clientWidth', { value: 1280 });
  tell({ type: 'watch', marks: [{ id: 3, selector: 'html', snippet: 'Pricing plans' }] });
  const answers = posts().filter((data) => (data as { type?: string }).type === 'anchors');
  expect(answers).toEqual([{ type: 'anchors', found: [{ id: 3, x: 0, y: 0 }] }]);
});
