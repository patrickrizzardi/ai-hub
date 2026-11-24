import { describe, expect, it } from 'bun:test';

import { fitScale, letterOf, splitLabels } from './versions';

// Bug: three versions whose labels share "Pause all — " show it three times and truncate the part
// that tells them apart; or labels that merely look alike lose their first words. Tier: High (pure
// formatter the version row stands on).
describe('splitLabels', () => {
  it('shows the shared words once and keeps the rest of each label', () => {
    expect(
      splitLabels(['Pause all — A: Top bar', 'Pause all — B: Tinted', 'Pause all — C: Status']),
    ).toEqual({
      lead: 'Pause all —',
      names: ['A: Top bar', 'B: Tinted', 'C: Status'],
    });
  });

  it.each([
    ['one label', ['Pause all — A']],
    ['no dash', ['A: one', 'B: two']],
    ['a label with another prefix', ['Pause all — A', 'Resume — B']],
  ])('leaves %s whole', (_name, labels) => {
    expect(splitLabels(labels)).toEqual({ lead: '', names: labels });
  });
});

describe('letterOf', () => {
  it('takes a leading capital and colon apart from the text', () => {
    expect(letterOf('A: Top-bar button')).toEqual({ letter: 'A', text: 'Top-bar button' });
    expect(letterOf('Top-bar button')).toEqual({ letter: null, text: 'Top-bar button' });
    expect(letterOf('AB: two letters')).toEqual({ letter: null, text: 'AB: two letters' });
  });
});

// Bug: a column of a width the page was never measured at gets a scale of 0 or Infinity, which draws
// a page of no size or a page of no end. Tier: High (the number every column is drawn by).
describe('fitScale', () => {
  it('is the column over the page, and nothing for no width', () => {
    expect(fitScale(330, 1440)).toBeCloseTo(0.229, 3);
    expect(fitScale(0, 1440)).toBeNull();
    expect(fitScale(330, 0)).toBeNull();
  });
});
