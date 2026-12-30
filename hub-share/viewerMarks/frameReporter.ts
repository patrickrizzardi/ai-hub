export interface ElementDescription {
  selector: string;
  snippet: string;
}

export const describeElement = (element: Element): ElementDescription => {
  const selectorMax = 1000;
  const snippetMax = 200;
  const depthMax = 6;
  const safeName = /^[A-Za-z_][\w-]*$/;
  const { ownerDocument } = element;

  const partOf = (node: Element): { part: string; unique: boolean } => {
    const tag = node.tagName.toLowerCase();
    const { id } = node;
    if (id !== '' && safeName.test(id) && ownerDocument.querySelectorAll(`#${id}`).length === 1) {
      return { part: `#${id}`, unique: true };
    }
    const classes = [...node.classList].filter((name) => safeName.test(name)).slice(0, 2);
    const own = tag + classes.map((name) => `.${name}`).join('');
    const parent = node.parentElement;
    if (parent === null) return { part: own, unique: false };
    const sameTag = [...parent.children].filter((child) => child.tagName === node.tagName);
    const order = sameTag.indexOf(node) + 1;
    return { part: sameTag.length > 1 ? `${own}:nth-of-type(${order})` : own, unique: false };
  };

  const parts: Array<string> = [];
  let node: Element | null = element;
  while (node !== null && parts.length < depthMax) {
    const { part, unique } = partOf(node);
    parts.unshift(part);
    if (unique || node.tagName === 'BODY' || node.tagName === 'HTML') break;
    node = node.parentElement;
  }
  const notPageText = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT']);
  const textNodes = ownerDocument.createTreeWalker(element, 4);
  let words = '';
  while (words.length <= snippetMax && textNodes.nextNode() !== null) {
    const owner = textNodes.currentNode.parentElement;
    if (owner === null || !notPageText.has(owner.tagName)) {
      words = (words + (textNodes.currentNode.textContent ?? '')).replace(/\s+/g, ' ').trimStart();
    }
  }
  const snippet = words.trim().slice(0, snippetMax);
  return { selector: parts.join(' > ').slice(0, selectorMax) || ':root', snippet };
};

interface WatchedMark {
  id: number;
  selector: string;
  snippet: string;
}

export const locateElement = (
  selector: string,
  snippet: string,
  describe: (element: Element) => ElementDescription,
): Element | null => {
  let candidates: Array<Element> = [];
  try {
    candidates = [...document.querySelectorAll(selector)];
  } catch {
    return null;
  }
  return candidates.find((candidate) => describe(candidate).snippet === snippet) ?? null;
};

const isWatchedList = (value: unknown): value is Array<WatchedMark> =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as WatchedMark).id === 'number' &&
      typeof (entry as WatchedMark).selector === 'string' &&
      typeof (entry as WatchedMark).snippet === 'string',
  );

const topLeftOf = (element: Element): { x: number; y: number } => {
  const box = element.getBoundingClientRect();
  return { x: box.left + window.scrollX, y: box.top + window.scrollY };
};

export const installFrameReporter = (
  describe: (element: Element) => ElementDescription,
  locate: (
    selector: string,
    snippet: string,
    describe: (element: Element) => ElementDescription,
  ) => Element | null,
): void => {
  const viewer = window.parent;
  let watched: Array<WatchedMark> = [];
  let lastAnchors = '';
  const reportAnchors = (): void => {
    if (document.documentElement.clientWidth === 0) return;
    const found = watched.flatMap((mark) => {
      const element = locate(mark.selector, mark.snippet, describe);
      return element === null ? [] : [{ id: mark.id, ...topLeftOf(element) }];
    });
    const text = JSON.stringify(found);
    if (text !== lastAnchors) {
      lastAnchors = text;
      viewer.postMessage({ type: 'anchors', found }, '*');
    }
  };
  const reportScroll = (): void => {
    viewer.postMessage({ type: 'scroll', scrollX: window.scrollX, scrollY: window.scrollY }, '*');
  };
  let queued = false;
  const reportScrollSoon = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      reportScroll();
      reportAnchors();
    });
  };
  const answerViewer = (event: MessageEvent): void => {
    if (event.source !== viewer || typeof event.data !== 'object' || event.data === null) return;
    const message = event.data as Record<string, unknown>;
    if (message['type'] === 'watch' && isWatchedList(message['marks'])) {
      watched = message['marks'];
      lastAnchors = '';
      reportAnchors();
      return;
    }
    const { x, y } = message;
    if (typeof x !== 'number' || typeof y !== 'number') return;
    if (message['type'] === 'elementAt' && typeof message['id'] === 'number') {
      const found = document.elementFromPoint(x, y);
      const described = found === null ? null : describe(found);
      viewer.postMessage(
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
  const attach = (): void => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('message', answerViewer, { signal });
    window.addEventListener('scroll', reportScrollSoon, { passive: true, signal });
    window.addEventListener('resize', reportScrollSoon, { signal });
    window.addEventListener('load', reportScrollSoon, { signal });
    layoutWatch?.disconnect();
    layoutWatch =
      typeof ResizeObserver === 'function' ? new ResizeObserver(reportScrollSoon) : null;
    layoutWatch?.observe(document.documentElement);
    reportScroll();
  };
  attach();
  const openDocument = document.open.bind(document);
  document.open = ((...args: [] | [string, string]): Document | WindowProxy => {
    const opened = Reflect.apply(openDocument, document, args) as Document | WindowProxy;
    attach();
    return opened;
  }) as typeof document.open;
};
