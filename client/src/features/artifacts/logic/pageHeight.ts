import type { PageSize } from './frameMessage';

/*
 * How tall an HTML frame is: its page's own content height, with no minimum.
 *
 * A page cannot tell its content from its viewport: `scrollHeight` is never less than the frame's
 * height, and a page using `100vh` or `min-height: 100vh` makes its content as tall as the frame.
 * Sizing the frame from that reading would pin it at whatever height it had (an 800 px frame holds
 * every short page at 800 px) or let it feed back on itself (a 100vh hero above 900 px of sections
 * is `frame + 900` tall in a frame of any height, so it would grow without end).
 *
 * So the page is measured in a frame PROBE_HEIGHT tall, where `vh` collapses and the reading is the
 * content's, and the frame is then made that tall:
 *   - probing:   the frame is at the probe; the next reading made there sets the height.
 *   - settled:   the frame is as tall as the content. A reading no taller than the frame is the
 *                frame echoing itself and is ignored. A taller one is real growth (a script added
 *                content) or `vh` feedback, so the frame goes back to probing to tell which.
 *   - verifying: probing again after a taller reading. A probe reading above the last one is real
 *                growth and the frame takes it; an equal one means the page grows with its frame, so
 *                the frame keeps its height and ignores taller readings from then on.
 * A new document or a new width starts over (`startProbing`). MAX_PAGE_HEIGHT stops a runaway.
 */
export const PROBE_HEIGHT = 1;
export const MAX_PAGE_HEIGHT = 32_000;

export interface PageHeightState {
  /** The frame's height now, in page px. */
  readonly height: number;
  readonly phase: 'probing' | 'settled' | 'verifying';
  /** The content height the last probe read; null before the first. */
  readonly content: number | null;
  /** A taller reading was only the page growing with its frame, so later ones are ignored. */
  readonly followsFrame: boolean;
}

/** A frame whose page is not measured yet: at the probe. */
export const startProbing = (): PageHeightState => ({
  height: PROBE_HEIGHT,
  phase: 'probing',
  content: null,
  followsFrame: false,
});

const clampHeight = (height: number): number =>
  Math.min(MAX_PAGE_HEIGHT, Math.max(PROBE_HEIGHT, Math.ceil(height)));

/** The state after the page reported its size. O(1) time and memory. */
export const readPage = (state: PageHeightState, size: PageSize): PageHeightState => {
  const reading = clampHeight(size.height);
  if (size.viewportHeight <= PROBE_HEIGHT) {
    if (state.phase === 'probing') {
      return { height: reading, phase: 'settled', content: reading, followsFrame: false };
    }
    if (state.phase === 'verifying') {
      const { content: previous } = state;
      if (previous === null || reading > previous) {
        return { height: reading, phase: 'settled', content: reading, followsFrame: false };
      }
      return { height: previous, phase: 'settled', content: previous, followsFrame: true };
    }
    return state;
  }
  const outgrown = state.phase === 'settled' && !state.followsFrame && reading > state.height;
  return outgrown ? { ...state, height: PROBE_HEIGHT, phase: 'verifying' } : state;
};
