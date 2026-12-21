import { describe, expect, it } from 'bun:test';

import { initialsOfEmail } from './marks';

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
