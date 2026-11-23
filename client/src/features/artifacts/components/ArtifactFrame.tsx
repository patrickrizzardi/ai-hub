import type { ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef } from 'react';

import type { PageSize, PageWheel } from '../logic/frameMessage';
import { parseFrameMessage } from '../logic/frameMessage';
import { guardArtifactHtml } from '../logic/reporter';

/** What the page under a point is: a selector that finds it again and the start of its text. */
export interface ElementReport {
  readonly selector: string | null;
  readonly snippet: string | null;
}

/** What the viewer asks of the sandboxed page. */
export interface FrameBridge {
  /** The element at a point of the page; null when the page did not answer in time. */
  readonly elementAt: (x: number, y: number) => Promise<ElementReport | null>;
}

/** How long the page has to name an element before the mark is saved without one. */
const ANSWER_WAIT_MS = 1_000;

interface ArtifactFrameProps {
  readonly html: string;
  readonly title: string;
  readonly bridgeRef: RefObject<FrameBridge | null>;
  /** The size of the page, on load and whenever it grows. */
  readonly onMetrics: (size: PageSize) => void;
  /** A wheel turn over the page: a sandboxed page never lets it reach the hub's window. */
  readonly onWheel: (wheel: PageWheel) => void;
}

/**
 * One HTML frame of an artifact in a sandboxed iframe, as tall as its page (the parent sizes it from
 * `onMetrics`), so it never scrolls. `sandbox="allow-scripts"` and nothing else: no
 * same-origin (so no cookies, storage or API of the hub), no popups, no top navigation, no forms.
 * The page gets the policy and the reporter first in its head (logic/reporter.ts). Messages are
 * taken only from this frame's own window, and their content is read as plain text and numbers,
 * never as HTML.
 */
export const ArtifactFrame = ({
  html,
  title,
  bridgeRef,
  onMetrics,
  onWheel,
}: ArtifactFrameProps): ReactElement => {
  const frame = useRef<HTMLIFrameElement>(null);
  const waiting = useRef(new Map<number, (report: ElementReport | null) => void>());
  const nextId = useRef(1);
  const latestMetrics = useRef(onMetrics);
  latestMetrics.current = onMetrics;
  const latestWheel = useRef(onWheel);
  latestWheel.current = onWheel;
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
      if (message.type === 'metrics') {
        latestMetrics.current(message);
      } else if (message.type === 'wheel') {
        latestWheel.current(message);
      } else {
        const settle = waiting.current.get(message.id);
        if (settle !== undefined) {
          waiting.current.delete(message.id);
          settle({ selector: message.selector, snippet: message.snippet });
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
    };
    return (): void => {
      bridgeRef.current = null;
    };
  }, [bridgeRef]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-scripts"
      srcDoc={document}
      className="bg-white block size-full border-0"
    />
  );
};
