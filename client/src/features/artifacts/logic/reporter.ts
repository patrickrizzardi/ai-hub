import { ARTIFACT_CSP } from '@shared/validation/ArtifactCsp';

import { describeElement } from './describeElement';

/*
 * What the hub puts into the page of an HTML artifact, ahead of everything the agent wrote: a
 * content security policy and a small reporter. The page runs in a frame with `sandbox="allow-scripts"`
 * only, so it has no cookies, no storage and no way into the hub; the policy closes the network too
 * (the page cannot fetch, post a form, load a frame or change the base address).
 *
 * The page scrolls inside its frame, which has a fixed height; the reporter tells the hub where, so a
 * mark drawn over the frame lands on the page's own pixels, and answers which element is under a point.
 *   hub -> page: {type:'elementAt', x, y, id}      point in the frame's own viewport
 *                {type:'scrollBy', x, y}           the wheel, forwarded while a pen tool holds the pointer
 *                {type:'scrollTo', x, y}           show a mark
 *                {type:'watch', marks:[{id, selector, snippet}]}   the elements marks were drawn on
 *   page -> hub: {type:'element', id, selector, snippet, anchor}   (all null when nothing is there; anchor
 *                is the element's top-left in page px)
 *                {type:'scroll', scrollX, scrollY}   on load, on scroll and resize, and again after the
 *                page rewrites itself with document.open()
 *                {type:'anchors', found:[{id, x, y}]}   where each watched element's top-left now is,
 *                whenever that changes (load, resize, the page growing); an element not found is left out
 */

/** Runs inside the frame. Finds the element a mark was drawn on: the one the selector names whose text is the snippet. */
const locateElement = (selector: string, snippet: string): Element | null => {
  let candidates: Array<Element> = [];
  try {
    candidates = [...document.querySelectorAll(selector)];
  } catch {
    return null;
  }
  return (
    candidates.find(
      (candidate) => candidate.textContent.replace(/\s+/g, ' ').trim().slice(0, 200) === snippet,
    ) ?? null
  );
};

/** Runs inside the frame. Self-contained: its source text is what the frame executes. */
const installReporter = (
  describe: (element: Element) => { selector: string; snippet: string },
  locate: (selector: string, snippet: string) => Element | null,
): void => {
  const hub = window.parent;
  let watched: Array<{ id: number; selector: string; snippet: string }> = [];
  let lastAnchors = '';
  const topLeftOf = (element: Element): { x: number; y: number } => {
    const box = element.getBoundingClientRect();
    return { x: box.left + window.scrollX, y: box.top + window.scrollY };
  };
  const reportAnchors = (): void => {
    if (document.documentElement.clientWidth === 0) {
      return;
    }
    const found = watched.flatMap((mark) => {
      const element = locate(mark.selector, mark.snippet);
      return element === null ? [] : [{ id: mark.id, ...topLeftOf(element) }];
    });
    const text = JSON.stringify(found);
    if (text !== lastAnchors) {
      lastAnchors = text;
      hub.postMessage({ type: 'anchors', found }, '*');
    }
  };
  const report = (): void => {
    hub.postMessage({ type: 'scroll', scrollX: window.scrollX, scrollY: window.scrollY }, '*');
  };
  let queued = false;
  const reportSoon = (): void => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        report();
        reportAnchors();
      });
    }
  };
  const answerHub = (event: MessageEvent): void => {
    if (event.source !== hub || typeof event.data !== 'object' || event.data === null) {
      return;
    }
    const message = event.data as Record<string, unknown>;
    const marks = message['marks'];
    if (message['type'] === 'watch' && Array.isArray(marks)) {
      watched = (marks as Array<Record<string, unknown>>).flatMap((mark) =>
        typeof mark['id'] === 'number' &&
        typeof mark['selector'] === 'string' &&
        typeof mark['snippet'] === 'string'
          ? [{ id: mark['id'], selector: mark['selector'], snippet: mark['snippet'] }]
          : [],
      );
      lastAnchors = '';
      reportAnchors();
      return;
    }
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
          anchor: found === null ? null : topLeftOf(found),
        },
        '*',
      );
    } else if (message['type'] === 'scrollBy') {
      window.scrollBy(x, y);
    } else if (message['type'] === 'scrollTo') {
      window.scrollTo(x, y);
    }
  };
  let listeners: AbortController | null = null;
  let layoutWatch: ResizeObserver | null = null;
  // Safe to run again: it takes the earlier listeners off before it adds its own.
  const attach = (): void => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('message', answerHub, { signal });
    window.addEventListener('scroll', reportSoon, { passive: true, signal });
    window.addEventListener('resize', reportSoon, { signal });
    window.addEventListener('load', reportSoon, { signal });
    layoutWatch?.disconnect();
    layoutWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(reportSoon) : null;
    layoutWatch?.observe(document.documentElement);
    report();
  };
  attach();
  // A self-rendering page ends with `document.open(); document.write(html); document.close()`. A
  // browser that follows the HTML spec then erases every listener on the window and document, which
  // would leave the hub's marks blind to the page's scroll and its element lookups unanswered.
  const openDocument = document.open.bind(document);
  document.open = ((...args: [] | [string, string]): Document | WindowProxy => {
    const opened = Reflect.apply(openDocument, document, args) as Document | WindowProxy;
    attach();
    return opened;
  }) as typeof document.open;
};

/** The reporter as the `<script>` the frame runs. */
const reporterScript = `(${installReporter.toString()})(${describeElement.toString()}, ${locateElement.toString()});`;

const headStart = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><script>${reporterScript}</script>`;

/**
 * Puts the policy and the reporter at the very start of the page, after a leading doctype only, so
 * nothing the agent wrote is parsed before them. The HTML parser makes the html and head elements
 * itself when it meets the meta, and ignores the agent's own `<head>` tag after it. Searching for
 * the agent's `<head>` instead is not safe: script before it, or a `<head>` inside a comment or a
 * string, puts the policy after agent code or out of the head. O(n) time and memory in the page's
 * length.
 */
export const guardArtifactHtml = (html: string): string => {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  const end = doctype === null ? 0 : doctype[0].length;
  return html.slice(0, end) + headStart + html.slice(end);
};
