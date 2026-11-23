/*
 * What the hub reads from a sandboxed page. The page is agent-written, so everything it posts is
 * untrusted: a message is taken only when its type is known and every field has the type the hub
 * expects, and text is cut to a length. Nothing here is ever read as HTML.
 */

const SELECTOR_MAX = 1_000;
const SNIPPET_MAX = 200;

/** The size of the frame's whole page, in the page's own pixels, and how tall the page's viewport was. */
export interface PageSize {
  readonly width: number;
  readonly height: number;
  /** The frame's height when the page measured itself: a page sized in `vh` reads that back as its height. */
  readonly viewportHeight: number;
}

/** A wheel turn inside the page, at a point of the page's own viewport. */
export interface PageWheel {
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 pixels, 1 lines, 2 pages (WheelEvent.deltaMode). */
  readonly deltaMode: number;
  readonly zoomGesture: boolean;
}

export type FrameMessage =
  | ({ readonly type: 'metrics' } & PageSize)
  | {
      readonly type: 'element';
      readonly id: number;
      readonly selector: string | null;
      readonly snippet: string | null;
    }
  | ({ readonly type: 'wheel' } & PageWheel);

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const textOrNull = (value: unknown, max: number): string | null =>
  typeof value === 'string' ? value.slice(0, max) : null;

/** The message a page posted, or null when it is not one the hub knows. O(1) time and memory. */
export const parseFrameMessage = (data: unknown): FrameMessage | null => {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const message = data as Record<string, unknown>;
  switch (message['type']) {
    case 'metrics': {
      const width = finite(message['width']);
      const height = finite(message['height']);
      const viewportHeight = finite(message['viewportHeight']);
      return width === null || height === null || viewportHeight === null
        ? null
        : { type: 'metrics', width, height, viewportHeight };
    }
    case 'element': {
      const id = finite(message['id']);
      return id === null
        ? null
        : {
            type: 'element',
            id,
            selector: textOrNull(message['selector'], SELECTOR_MAX),
            snippet: textOrNull(message['snippet'], SNIPPET_MAX),
          };
    }
    case 'wheel': {
      const x = finite(message['x']);
      const y = finite(message['y']);
      const deltaX = finite(message['deltaX']);
      const deltaY = finite(message['deltaY']);
      const deltaMode = finite(message['deltaMode']);
      if (x === null || y === null || deltaX === null || deltaY === null || deltaMode === null) {
        return null;
      }
      return {
        type: 'wheel',
        x,
        y,
        deltaX,
        deltaY,
        deltaMode,
        zoomGesture: message['ctrlKey'] === true || message['metaKey'] === true,
      };
    }
    default:
      return null;
  }
};
