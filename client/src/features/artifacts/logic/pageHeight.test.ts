import { describe, expect, it } from 'bun:test';

import { MAX_PAGE_HEIGHT, PROBE_HEIGHT, readPage, startProbing } from './pageHeight';
import type { PageHeightState } from './pageHeight';

const read = (state: PageHeightState, height: number, viewportHeight: number): PageHeightState =>
  readPage(state, { width: 1280, height, viewportHeight });

/**
 * A page whose height is `own + vh * frameHeight`, as a page with a 100vh hero above `own` px of
 * sections is, read by the frame's report at the frame's current height.
 */
const sizedAsVh = (own: number, vh: number) => (frameHeight: number) => ({
  height: own + vh * frameHeight,
  viewportHeight: frameHeight,
});

// Bug: a short page gets an 800 px frame with a white tail, or a `100vh` page pins its frame, or
// one with a 100vh hero above more content grows its frame without end, because the frame's own
// height is read back as the page's. Tier: Medium (what every frame's height stands on).
describe('readPage', () => {
  it('takes the reading made at the probe as the content height, short or tall', () => {
    expect(read(startProbing(), 240, PROBE_HEIGHT).height).toBe(240);
    expect(read(startProbing(), 6200.4, PROBE_HEIGHT).height).toBe(6201);
  });

  it('ignores the frame echoing its own height, so a plain 100vh page settles', () => {
    const settled = read(startProbing(), 240, PROBE_HEIGHT);
    expect(read(settled, 240, 240)).toBe(settled);
  });

  it('takes real growth after a probe confirms it', () => {
    const settled = read(startProbing(), 240, PROBE_HEIGHT);
    const verifying = read(settled, 500, 240);
    expect(verifying.height).toBe(PROBE_HEIGHT);
    expect(read(verifying, 500, PROBE_HEIGHT).height).toBe(500);
  });

  it('settles a page that grows with its frame and then ignores its growth', () => {
    const page = sizedAsVh(900, 1);
    let state = startProbing();
    let rounds = 0;
    for (; rounds < 20; rounds += 1) {
      const next = readPage(state, { width: 1280, ...page(state.height) });
      if (next === state) {
        break;
      }
      state = next;
    }
    expect(rounds).toBeLessThan(20);
    expect(state.height).toBe(901);
    expect(state.followsFrame).toBe(true);
  });

  it('caps a page that grows past the limit', () => {
    expect(read(startProbing(), 90_000, PROBE_HEIGHT).height).toBe(MAX_PAGE_HEIGHT);
  });
});
