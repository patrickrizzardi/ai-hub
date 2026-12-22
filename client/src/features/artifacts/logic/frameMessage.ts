/*
 * What the hub reads from a sandboxed page. The page is agent-written, so everything it posts is
 * untrusted: a message is taken only when its type is known and every field has the type the hub
 * expects, and text is cut to a length. Nothing here is ever read as HTML.
 */

const SELECTOR_MAX = 1_000;
const SNIPPET_MAX = 200;

/** Where the page is scrolled, in the page's own pixels. */
export interface PageScroll {
  readonly scrollX: number;
  readonly scrollY: number;
}

/** Where a mark's element now sits in the page: its top-left, in page px. */
export interface FoundAnchor {
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

export type FrameMessage =
  | ({ readonly type: 'scroll' } & PageScroll)
  | {
      readonly type: 'element';
      readonly id: number;
      readonly selector: string | null;
      readonly snippet: string | null;
      /** The element's top-left in page px; null when the page named no element. */
      readonly anchor: { readonly x: number; readonly y: number } | null;
    }
  | { readonly type: 'anchors'; readonly found: ReadonlyArray<FoundAnchor> };

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const pointOrNull = (value: unknown): { x: number; y: number } | null => {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const point = value as Record<string, unknown>;
  const x = finite(point['x']);
  const y = finite(point['y']);
  return x === null || y === null ? null : { x, y };
};

const foundOf = (value: unknown): ReadonlyArray<FoundAnchor> => {
  if (!Array.isArray(value)) {
    return [];
  }
  return (value as ReadonlyArray<unknown>).flatMap((entry) => {
    const point = pointOrNull(entry);
    const id = typeof entry === 'object' && entry !== null ? finite((entry as Record<string, unknown>)['id']) : null;
    return point === null || id === null ? [] : [{ id, ...point }];
  });
};

const textOrNull = (value: unknown, max: number): string | null =>
  typeof value === 'string' ? value.slice(0, max) : null;

/** The message a page posted, or null when it is not one the hub knows. O(1) time and memory. */
export const parseFrameMessage = (data: unknown): FrameMessage | null => {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const message = data as Record<string, unknown>;
  switch (message['type']) {
    case 'scroll': {
      const scrollX = finite(message['scrollX']);
      const scrollY = finite(message['scrollY']);
      return scrollX === null || scrollY === null ? null : { type: 'scroll', scrollX, scrollY };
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
            anchor: pointOrNull(message['anchor']),
          };
    }
    case 'anchors':
      return { type: 'anchors', found: foundOf(message['found']) };
    default:
      return null;
  }
};
