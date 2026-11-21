import { describeElement } from './describeElement';

/*
 * What the hub puts into the page of an HTML artifact, ahead of everything the agent wrote: a
 * content security policy and a small reporter. The page runs in a frame with `sandbox="allow-scripts"`
 * only, so it has no cookies, no storage and no way into the hub; the policy closes the network too
 * (the page cannot fetch, post a form, load a frame or change the base address).
 *
 * The reporter answers the hub, which is its only reader:
 *   hub -> page: {type:'elementAt', x, y, id}      point in the frame's own viewport
 *                {type:'scrollBy', x, y}           forwarded wheel while a pen tool holds the pointer
 *                {type:'scrollTo', x, y}           show a mark
 *   page -> hub: {type:'element', id, selector, snippet}   (selector and snippet null when nothing is there)
 *                {type:'metrics', scrollX, scrollY, width, height}   on load, scroll and resize
 */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join('; ');

/** Runs inside the frame. Self-contained: its source text is what the frame executes. */
const installReporter = (
  describe: (element: Element) => { selector: string; snippet: string },
): void => {
  const hub = window.parent;
  const report = (): void => {
    const root = document.documentElement;
    hub.postMessage(
      {
        type: 'metrics',
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        width: root.scrollWidth,
        height: root.scrollHeight,
      },
      '*',
    );
  };
  let queued = false;
  const reportSoon = (): void => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        report();
      });
    }
  };
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== hub || typeof event.data !== 'object' || event.data === null) {
      return;
    }
    const message = event.data as Record<string, unknown>;
    const { x, y } = message;
    if (typeof x !== 'number' || typeof y !== 'number') {
      return;
    }
    if (message['type'] === 'elementAt' && typeof message['id'] === 'number') {
      const found = document.elementFromPoint(x, y);
      const described = found === null ? null : describe(found);
      hub.postMessage(
        {
          type: 'element',
          id: message['id'],
          selector: described === null ? null : described.selector,
          snippet: described === null ? null : described.snippet,
        },
        '*',
      );
    } else if (message['type'] === 'scrollBy') {
      window.scrollBy(x, y);
    } else if (message['type'] === 'scrollTo') {
      window.scrollTo(x, y);
    }
  });
  window.addEventListener('scroll', reportSoon, { passive: true });
  window.addEventListener('resize', reportSoon);
  window.addEventListener('load', report);
  new ResizeObserver(reportSoon).observe(document.documentElement);
  report();
};

/** The reporter as the `<script>` the frame runs. */
const reporterScript = `(${installReporter.toString()})(${describeElement.toString()});`;

const headStart = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><script>${reporterScript}</script>`;

/**
 * Puts the policy and the reporter first in the page's `<head>`, making the head (and the html
 * element) when the page has none, after a doctype when it has one, so nothing the agent wrote
 * runs before the policy. O(n) time and memory in the page's length.
 */
export const guardArtifactHtml = (html: string): string => {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head !== null) {
    const end = head.index + head[0].length;
    return html.slice(0, end) + headStart + html.slice(end);
  }
  const root = /<html(?:\s[^>]*)?>/i.exec(html);
  if (root !== null) {
    const end = root.index + root[0].length;
    return `${html.slice(0, end)}<head>${headStart}</head>${html.slice(end)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const end = doctype === null ? 0 : doctype[0].length;
  return `${html.slice(0, end)}<head>${headStart}</head>${html.slice(end)}`;
};
