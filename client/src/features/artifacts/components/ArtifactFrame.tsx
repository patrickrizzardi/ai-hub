import type { CSSProperties, ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef } from 'react';

import { cx } from '@/lib/cx';

import type { WatchedMark } from '../logic/anchors';
import type { FoundAnchor, PageScroll } from '../logic/frameMessage';
import { parseFrameMessage } from '../logic/frameMessage';
import { guardArtifactHtml } from '../logic/reporter';

/** What the page under a point is: a selector that finds it again and the start of its text. */
export interface ElementReport {
  readonly selector: string | null;
  readonly snippet: string | null;
  /** The element's top-left in page px, kept with the mark so it can follow the element. */
  readonly anchor: { readonly x: number; readonly y: number } | null;
}

/** What the viewer asks of the sandboxed page. */
export interface FrameBridge {
  /** The element at a point of the frame's viewport; null when the page did not answer in time. */
  readonly elementAt: (x: number, y: number) => Promise<ElementReport | null>;
  readonly scrollBy: (x: number, y: number) => void;
  readonly scrollTo: (x: number, y: number) => void;
  /** The elements marks were drawn on; the page answers with where each now sits. */
  readonly watch: (marks: ReadonlyArray<WatchedMark>) => void;
}

/** How long the page has to name an element before the mark is saved without one. */
const ANSWER_WAIT_MS = 1_000;

interface ArtifactFrameProps {
  readonly html: string;
  readonly title: string;
  readonly bridgeRef: RefObject<FrameBridge | null>;
  /** Where the page is scrolled, on load and whenever it changes. */
  readonly onScroll: (scroll: PageScroll) => void;
  /** Where the watched elements are now, on load and whenever the page's layout changes. */
  readonly onAnchors: (found: ReadonlyArray<FoundAnchor>) => void;
  /** The marks to follow: asked of the page again whenever the list or the page changes. */
  readonly watching: ReadonlyArray<WatchedMark>;
  /** The frame's box: the viewer's area in Tabs, the page-sized box a Side by side column scales. */
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * One HTML frame of an artifact in a sandboxed iframe of a fixed size; the page scrolls inside it
 * and reports where (`onScroll`). `sandbox="allow-scripts"` and nothing else: no
 * same-origin (so no cookies, storage or API of the hub), no popups, no top navigation, no forms.
 * The page gets the policy and the reporter first in its head (logic/reporter.ts). Messages are
 * taken only from this frame's own window, and their content is read as plain text and numbers,
 * never as HTML.
 */
export const ArtifactFrame = ({
  html,
  title,
  bridgeRef,
  onScroll,
  onAnchors,
  watching,
  className = 'size-full',
  style,
}: ArtifactFrameProps): ReactElement => {
  const frame = useRef<HTMLIFrameElement>(null);
  const waiting = useRef(new Map<number, (report: ElementReport | null) => void>());
  const nextId = useRef(1);
  const latestScroll = useRef(onScroll);
  latestScroll.current = onScroll;
  const latestAnchors = useRef(onAnchors);
  latestAnchors.current = onAnchors;
  const document = useMemo(() => guardArtifactHtml(html), [html]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const target = frame.current?.contentWindow;
      if (target === null || target === undefined || event.source !== target) {
        return;
      }
      const message = parseFrameMessage(event.data);
      if (message === null) {
        return;
      }
      if (message.type === 'scroll') {
        latestScroll.current(message);
      } else if (message.type === 'anchors') {
        latestAnchors.current(message.found);
      } else {
        const settle = waiting.current.get(message.id);
        if (settle !== undefined) {
          waiting.current.delete(message.id);
          settle({ selector: message.selector, snippet: message.snippet, anchor: message.anchor });
        }
      }
    };
    window.addEventListener('message', onMessage);
    return (): void => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    const send = (message: Record<string, unknown>): void => {
      // a srcdoc frame has an opaque origin, so "*" is the only target the browser accepts
      frame.current?.contentWindow?.postMessage(message, '*');
    };
    bridgeRef.current = {
      elementAt: async (x, y): Promise<ElementReport | null> =>
        new Promise((resolve) => {
          const id = nextId.current;
          nextId.current += 1;
          const timer = setTimeout(() => {
            waiting.current.delete(id);
            resolve(null);
          }, ANSWER_WAIT_MS);
          waiting.current.set(id, (report) => {
            clearTimeout(timer);
            resolve(report);
          });
          send({ type: 'elementAt', x, y, id });
        }),
      scrollBy: (x, y): void => send({ type: 'scrollBy', x, y }),
      scrollTo: (x, y): void => send({ type: 'scrollTo', x, y }),
      watch: (marks): void => send({ type: 'watch', marks }),
    };
    return (): void => {
      bridgeRef.current = null;
    };
  }, [bridgeRef]);

  const watchingRef = useRef(watching);
  watchingRef.current = watching;
  const watchingKey = JSON.stringify(watching);
  useEffect(() => {
    bridgeRef.current?.watch(watchingRef.current);
  }, [bridgeRef, watchingKey]);

  return (
    <iframe
      ref={frame}
      onLoad={() => bridgeRef.current?.watch(watchingRef.current)}
      title={title}
      sandbox="allow-scripts"
      srcDoc={document}
      style={style}
      className={cx('bg-white block border-0', className)}
    />
  );
};
