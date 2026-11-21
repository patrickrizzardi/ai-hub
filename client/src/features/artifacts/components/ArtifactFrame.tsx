import type { ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef } from 'react';

import { guardArtifactHtml } from '../logic/reporter';

/** What the page under a point is: a selector that finds it again and the start of its text. */
export interface ElementReport {
  readonly selector: string | null;
  readonly snippet: string | null;
}

/** The frame's scroll position and the size of its page, in the page's own pixels. */
export interface FrameMetrics {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly width: number;
  readonly height: number;
}

/** What the viewer asks of the sandboxed page. */
export interface FrameBridge {
  /** The element at a point of the frame's viewport; null when the page did not answer in time. */
  readonly elementAt: (x: number, y: number) => Promise<ElementReport | null>;
  readonly scrollBy: (x: number, y: number) => void;
  readonly scrollTo: (x: number, y: number) => void;
}

/** How long the page has to name an element before the mark is saved without one. */
const ANSWER_WAIT_MS = 1_000;
const SELECTOR_MAX = 1_000;
const SNIPPET_MAX = 200;

const textOrNull = (value: unknown, max: number): string | null =>
  typeof value === 'string' ? value.slice(0, max) : null;

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

interface ArtifactFrameProps {
  readonly html: string;
  readonly title: string;
  readonly bridgeRef: RefObject<FrameBridge | null>;
  readonly onMetrics: (metrics: FrameMetrics) => void;
}

/**
 * An HTML artifact in a sandboxed frame. `sandbox="allow-scripts"` and nothing else: no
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
}: ArtifactFrameProps): ReactElement => {
  const frame = useRef<HTMLIFrameElement>(null);
  const waiting = useRef(new Map<number, (report: ElementReport | null) => void>());
  const nextId = useRef(1);
  const latestMetrics = useRef(onMetrics);
  latestMetrics.current = onMetrics;
  const document = useMemo(() => guardArtifactHtml(html), [html]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const target = frame.current?.contentWindow;
      if (target === null || target === undefined || event.source !== target) {
        return;
      }
      const data: unknown = event.data;
      if (typeof data !== 'object' || data === null) {
        return;
      }
      const message = data as Record<string, unknown>;
      if (message['type'] === 'metrics') {
        const scrollX = finite(message['scrollX']);
        const scrollY = finite(message['scrollY']);
        const width = finite(message['width']);
        const height = finite(message['height']);
        if (scrollX !== null && scrollY !== null && width !== null && height !== null) {
          latestMetrics.current({ scrollX, scrollY, width, height });
        }
      } else if (message['type'] === 'element') {
        const id = finite(message['id']);
        const settle = id === null ? undefined : waiting.current.get(id);
        if (id !== null && settle !== undefined) {
          waiting.current.delete(id);
          settle({
            selector: textOrNull(message['selector'], SELECTOR_MAX),
            snippet: textOrNull(message['snippet'], SNIPPET_MAX),
          });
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
