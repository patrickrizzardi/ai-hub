import { describe, expect, it } from 'bun:test';

import { parseFrameMessage } from './frameMessage';

// Bug: a sandboxed page, which is agent-written, posts a malformed or hostile message that the hub
// trusts: a NaN height sizes the frame wrongly, a long selector is saved whole.
// Tier: High (untrusted input).
describe('parseFrameMessage', () => {
  it('takes the page size', () => {
    expect(
      parseFrameMessage({ type: 'metrics', width: 1280, height: 5400, viewportHeight: 1 }),
    ).toEqual({
      type: 'metrics',
      width: 1280,
      height: 5400,
      viewportHeight: 1,
    });
  });

  it('refuses a size that is not a finite number', () => {
    expect(parseFrameMessage({ type: 'metrics', width: 1280, height: Number.NaN })).toBeNull();
    expect(parseFrameMessage({ type: 'metrics', width: '1280', height: 100 })).toBeNull();
    expect(parseFrameMessage({ type: 'metrics', width: 100, height: Infinity })).toBeNull();
    expect(parseFrameMessage({ type: 'metrics', width: 100 })).toBeNull();
    expect(parseFrameMessage({ type: 'metrics', width: 100, height: 50 })).toBeNull();
  });

  it('takes a wheel turn and reads Ctrl or ⌘ as a zoom gesture', () => {
    const turn = { type: 'wheel', x: 10, y: 20, deltaX: 0, deltaY: -30, deltaMode: 0 };
    expect(parseFrameMessage({ ...turn, ctrlKey: false, metaKey: false })).toMatchObject({
      type: 'wheel',
      deltaY: -30,
      zoomGesture: false,
    });
    expect(parseFrameMessage({ ...turn, ctrlKey: true })).toMatchObject({ zoomGesture: true });
    expect(parseFrameMessage({ ...turn, metaKey: true })).toMatchObject({ zoomGesture: true });
    // anything but a real true is no gesture
    expect(parseFrameMessage({ ...turn, ctrlKey: 'yes' })).toMatchObject({ zoomGesture: false });
  });

  it('refuses a wheel turn with a missing or non-numeric field', () => {
    expect(
      parseFrameMessage({ type: 'wheel', x: 1, y: 2, deltaX: 0, deltaY: '5', deltaMode: 0 }),
    ).toBeNull();
    expect(parseFrameMessage({ type: 'wheel', x: 1, y: 2, deltaX: 0, deltaY: 5 })).toBeNull();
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

  it('ignores an unknown type and anything that is not an object', () => {
    expect(parseFrameMessage({ type: 'navigate', to: 'x' })).toBeNull();
    expect(parseFrameMessage('metrics')).toBeNull();
    expect(parseFrameMessage(null)).toBeNull();
    expect(parseFrameMessage(undefined)).toBeNull();
  });
});
