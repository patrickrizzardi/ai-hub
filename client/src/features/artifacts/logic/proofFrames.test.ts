import { describe, expect, it } from 'bun:test';

import { formatClock, headStandingOf, repoRenderOf } from './proofFrames';

describe('repoRenderOf', () => {
  it('picks the renderer from the path extension, whatever the case', () => {
    expect(repoRenderOf('docs/feature-map.md')).toBe('markdown');
    expect(repoRenderOf('docs/README.MARKDOWN')).toBe('markdown');
    expect(repoRenderOf('site/index.html')).toBe('html');
    expect(repoRenderOf('feature-map.json')).toBe('text');
    expect(repoRenderOf('Makefile')).toBe('text');
    expect(repoRenderOf('docs.md/notes')).toBe('text');
  });
});

describe('headStandingOf', () => {
  const head = '9f3c2a1'.padEnd(40, '0');
  it('is current when the proof head and the newest verdict head are the same commit, short or full', () => {
    expect(headStandingOf('9f3c2a1', head)).toBe('current');
    expect(headStandingOf(head, head)).toBe('current');
  });
  it('is older when the newest verdict is for another commit', () => {
    expect(headStandingOf('9f3c2a1', 'b71e0d4'.padEnd(40, '0'))).toBe('older');
  });
  it('is unknown without either head', () => {
    expect(headStandingOf(null, head)).toBe('unknown');
    expect(headStandingOf('9f3c2a1', null)).toBe('unknown');
  });
});

describe('formatClock', () => {
  it('writes minutes and zero-padded seconds', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(102.9)).toBe('1:42');
    expect(formatClock(3601)).toBe('60:01');
  });
});
