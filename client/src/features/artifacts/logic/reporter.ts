import { describeElement } from './describeElement';

/*
 * What the hub puts into the page of an HTML artifact, ahead of everything the agent wrote: a
 * content security policy and a small reporter. The page runs in a frame with `sandbox="allow-scripts"`
 * only, so it has no cookies, no storage and no way into the hub; the policy closes the network too
 * (the page cannot fetch, post a form, load a frame or change the base address).
 *
 * The page is shown at its whole height inside the hub's canvas, so nothing in the frame scrolls:
 * the page's root never scrolls (`html` overflow is hidden), and the wheel, which a sandboxed frame
 * never lets reach the hub's window, is forwarded to the canvas instead.
 *
 * The reporter answers the hub, which is its only reader:
 *   hub -> page: {type:'elementAt', x, y, id}      point in the frame's own viewport, which is the page
 *                {type:'measure'}                  asks for a 'metrics' now (logic/sizeRequest.ts)
 *   page -> hub: {type:'element', id, selector, snippet}   (selector and snippet null when nothing is there)
 *                {type:'metrics', width, height, viewportHeight}   the whole page's size and the frame's
 *                height when it measured; from load on, on growth and resize, and again after the
 *                page rewrites itself with document.open()
 *                {type:'wheel', x, y, deltaX, deltaY, deltaMode, ctrlKey, metaKey}   a wheel turn, for the canvas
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
  // Not before the page has loaded: the reporter runs in the head, where the page is only as tall
  // as the frame, and a first size that small would make Fit all fit a page that is not there yet.
  const report = (): void => {
    if (document.readyState !== 'complete') {
      return;
    }
    const root = document.documentElement;
    hub.postMessage(
      {
        type: 'metrics',
        width: root.scrollWidth,
        height: root.scrollHeight,
        viewportHeight: window.innerHeight,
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
  const answerHub = (event: MessageEvent): void => {
    if (event.source !== hub || typeof event.data !== 'object' || event.data === null) {
      return;
    }
    const message = event.data as Record<string, unknown>;
    // the hub asks for the size when the frame loads, and again until the first answer
    if (message['type'] === 'measure') {
      report();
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
        },
        '*',
      );
    }
  };
  const forwardWheel = (event: WheelEvent): void => {
    event.preventDefault();
    hub.postMessage(
      {
        type: 'wheel',
        x: event.clientX,
        y: event.clientY,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      },
      '*',
    );
  };
  const sizeObserver = new ResizeObserver(reportSoon);
  // the page's root can be a new element (see `attach`), so the observer is pointed at it again
  const watchRoot = (): void => {
    sizeObserver.disconnect();
    // `documentElement` is typed as always there, but between open() and the first write it is not
    const root = document.querySelector('html');
    if (root !== null) {
      sizeObserver.observe(root);
    }
    report();
  };
  let listeners: AbortController | null = null;
  // Safe to run again: it takes the earlier listeners off before it adds its own.
  const attach = (): void => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('message', answerHub, { signal });
    // not passive: a Ctrl or ⌘ wheel (a trackpad pinch) would zoom the whole hub page otherwise
    window.addEventListener('wheel', forwardWheel, { passive: false, signal });
    window.addEventListener('resize', reportSoon, { signal });
    window.addEventListener('load', watchRoot, { signal });
    // a page that is still loading when its size is first asked for is asked again when it is done
    document.addEventListener('readystatechange', report, { signal });
    watchRoot();
  };
  attach();
  // A self-rendering page ends with `document.open(); document.write(html); document.close()`. That
  // replaces the page's root element, which leaves the size observer watching an element that is no
  // longer in the document, and a browser that follows the HTML spec also erases every listener on the
  // window and document. Left alone the frame would never report again and stay at its probe height.
  const openDocument = document.open.bind(document);
  document.open = ((...args: [] | [string, string]): Document | WindowProxy => {
    const opened = Reflect.apply(openDocument, document, args) as Document | WindowProxy;
    attach();
    return opened;
  }) as typeof document.open;
};

/** The reporter as the `<script>` the frame runs. */
const reporterScript = `(${installReporter.toString()})(${describeElement.toString()});`;

// The page never scrolls inside its frame: the frame is as tall as the page, and a page wider than
// its frame is cut rather than given a scrollbar. `!important` so the page's own rules cannot undo it.
const NO_SCROLL_STYLE = '<style>html{overflow:hidden !important}</style>';

const headStart = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">${NO_SCROLL_STYLE}<script>${reporterScript}</script>`;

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
