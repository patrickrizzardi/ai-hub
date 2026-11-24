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

export type FrameMessage =
  | ({ readonly type: 'scroll' } & PageScroll)
  | {
      readonly type: 'element';
      readonly id: number;
      readonly selector: string | null;
      readonly snippet: string | null;
    };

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
          };
    }
    default:
      return null;
  }
};
