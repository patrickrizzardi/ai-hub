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
  const snippet = element.textContent.replace(/\s+/g, ' ').trim().slice(0, snippetMax);
  return { selector: parts.join(' > ').slice(0, selectorMax) || ':root', snippet };
};

export const installFrameReporter = (describe: (element: Element) => ElementDescription): void => {
  const viewer = window.parent;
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
    });
  };
  const answerViewer = (event: MessageEvent): void => {
    if (event.source !== viewer || typeof event.data !== 'object' || event.data === null) return;
    const message = event.data as Record<string, unknown>;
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
  const attach = (): void => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener('message', answerViewer, { signal });
    window.addEventListener('scroll', reportScrollSoon, { passive: true, signal });
    window.addEventListener('resize', reportScrollSoon, { signal });
    window.addEventListener('load', reportScroll, { signal });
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
