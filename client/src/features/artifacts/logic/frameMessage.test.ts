import { describe, expect, it } from 'bun:test';

import { parseFrameMessage } from './frameMessage';

// Bug: a sandboxed page, which is agent-written, posts a malformed or hostile message that the hub
// trusts: a NaN scroll puts every mark in the wrong place, a long selector is saved whole.
// Tier: High (untrusted input).
describe('parseFrameMessage', () => {
  it('takes the scroll position', () => {
    expect(parseFrameMessage({ type: 'scroll', scrollX: 0, scrollY: 540 })).toEqual({
      type: 'scroll',
      scrollX: 0,
      scrollY: 540,
    });
  });

  it('refuses a scroll that is not a finite number', () => {
    expect(parseFrameMessage({ type: 'scroll', scrollX: 0, scrollY: Number.NaN })).toBeNull();
    expect(parseFrameMessage({ type: 'scroll', scrollX: '0', scrollY: 10 })).toBeNull();
    expect(parseFrameMessage({ type: 'scroll', scrollX: 0, scrollY: Infinity })).toBeNull();
    expect(parseFrameMessage({ type: 'scroll', scrollX: 0 })).toBeNull();
  });

  it('cuts an element report to the lengths the hub stores and nulls other types', () => {
    const report = parseFrameMessage({
      type: 'element',
      id: 3,
      selector: 's'.repeat(5000),
      snippet: 't'.repeat(900),
    });
    expect(report).toMatchObject({ type: 'element', id: 3 });
    expect(report !== null && report.type === 'element' && report.selector?.length).toBe(1000);
    expect(report !== null && report.type === 'element' && report.snippet?.length).toBe(200);
    expect(parseFrameMessage({ type: 'element', id: 3, selector: 7, snippet: null })).toMatchObject(
      { selector: null, snippet: null },
    );
  });

  it('takes where the watched elements are and the anchor of a named element, and drops bad entries', () => {
    expect(
      parseFrameMessage({
        type: 'anchors',
        found: [{ id: 4, x: 192, y: 24 }, { id: 5, x: 'a', y: 1 }, { x: 1, y: 1 }, 'x'],
      }),
    ).toEqual({ type: 'anchors', found: [{ id: 4, x: 192, y: 24 }] });
    expect(parseFrameMessage({ type: 'anchors', found: 'nope' })).toEqual({
      type: 'anchors',
      found: [],
    });
    expect(
      parseFrameMessage({
        type: 'element',
        id: 1,
        selector: 'p',
        snippet: 'a',
        anchor: { x: 3, y: 4 },
      }),
    ).toMatchObject({ anchor: { x: 3, y: 4 } });
    expect(
      parseFrameMessage({
        type: 'element',
        id: 1,
        selector: 'p',
        snippet: 'a',
        anchor: { x: NaN, y: 4 },
      }),
    ).toMatchObject({ anchor: null });
  });

  it('ignores an unknown type, including the size and wheel messages the canvas read', () => {
    expect(parseFrameMessage({ type: 'navigate', to: 'x' })).toBeNull();
    expect(
      parseFrameMessage({ type: 'metrics', width: 1, height: 2, viewportHeight: 3 }),
    ).toBeNull();
    expect(
      parseFrameMessage({ type: 'wheel', x: 1, y: 2, deltaX: 0, deltaY: 5, deltaMode: 0 }),
    ).toBeNull();
    expect(parseFrameMessage('scroll')).toBeNull();
    expect(parseFrameMessage(null)).toBeNull();
  });
});
