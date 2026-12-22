import { describe, expect, it } from 'bun:test';

import { markRow } from '../testRows';
import { changeCountsOf, changesLabelOf, initialsOfEmail, sendLabelOf } from './marks';

describe('High: initials on an outside mark', () => {
  it('takes the first letters of the first two words before the @, or two letters of a single word, as the shared page does', () => {
    expect(initialsOfEmail('dana.kowalski@northwind-legal.com')).toBe('DK');
    expect(initialsOfEmail('rui.okafor-lindqvist@x.co')).toBe('RO');
    expect(initialsOfEmail('sam@vpm.solutions')).toBe('SA');
  });

  it('gives nothing for an address with no letters before the @', () => {
    expect(initialsOfEmail('@x.co')).toBe('');
    expect(initialsOfEmail('')).toBe('');
  });
});

describe('Medium: the Send button words what will go to the agent', () => {
  const counts = (
    waiting: Array<Parameters<typeof markRow>[1]>,
  ): ReturnType<typeof changeCountsOf> =>
    changeCountsOf(waiting.map((over, order) => markRow(order + 1, over)));

  it.each([
    [[{ change: 'new' }], 'Send 1 new mark', '1 change'],
    [[{ change: 'new' }, { change: 'new' }], 'Send 2 new marks', '2 changes'],
    [[{ change: 'changed' }], 'Send 1 changed mark', '1 change'],
    [[{ change: 'deleted' }, { change: 'deleted' }], 'Send 2 deleted marks', '2 changes'],
    [
      [{ change: 'new' }, { change: 'changed' }, { change: 'deleted' }, { change: null }],
      'Send 1 new · 1 changed · 1 deleted',
      '3 changes',
    ],
    [[{ change: 'changed' }, { change: 'deleted' }], 'Send 1 changed · 1 deleted', '2 changes'],
  ] as const)('with %j the button says "%s" and the strip says "%s"', (waiting, button, strip) => {
    const found = counts([...waiting]);
    expect(sendLabelOf(found)).toBe(button);
    expect(changesLabelOf(found)).toBe(strip);
  });
});
