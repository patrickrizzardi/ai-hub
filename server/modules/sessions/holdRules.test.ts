import { describe, expect, test } from 'bun:test';
import { holdingParty, isHeld, NO_HOLDS, placeHold, releaseHold } from './holdRules';

/*
 * Who may hold and who may release a session (holdRules.ts). High tier: they decide whether an agent
 * runs. Bug caught: an agent's resume starting a session the owner holds, Resume all releasing an
 * agent's hold, or a Kill leaving a hold the killer may release.
 */

const both = { owner: true, agent: true };

describe('placeHold', () => {
  test('sets only the setter’s hold and leaves the other standing', () => {
    expect(placeHold(NO_HOLDS, 'agent')).toEqual({ owner: false, agent: true });
    expect(placeHold({ owner: false, agent: true }, 'owner')).toEqual(both);
  });

  test('setting a hold that stands changes nothing', () => {
    expect(placeHold(both, 'owner')).toEqual(both);
  });
});

describe('releaseHold', () => {
  test('an agent’s release leaves the owner’s hold standing', () => {
    expect(releaseHold(both, 'agent')).toEqual({ owner: true, agent: false });
  });

  test('the owner’s per-agent Resume clears both holds', () => {
    expect(releaseHold(both, 'owner')).toEqual(NO_HOLDS);
  });

  test('Resume all clears the owner’s hold only', () => {
    expect(releaseHold(both, 'ownerWide')).toEqual({ owner: false, agent: true });
  });

  test('a Kill by the owner clears both, a Kill by an agent clears the agent’s only', () => {
    expect(releaseHold(both, 'killByOwner')).toEqual(NO_HOLDS);
    expect(releaseHold(both, 'killByAgent')).toEqual({ owner: true, agent: false });
  });

  test('releasing a hold that is not there changes nothing', () => {
    expect(releaseHold(NO_HOLDS, 'owner')).toEqual(NO_HOLDS);
    expect(releaseHold({ owner: true, agent: false }, 'agent')).toEqual({
      owner: true,
      agent: false,
    });
  });
});

describe('isHeld and holdingParty', () => {
  test('held while either hold stands', () => {
    expect(isHeld(NO_HOLDS)).toBe(false);
    expect(isHeld({ owner: true, agent: false })).toBe(true);
    expect(isHeld({ owner: false, agent: true })).toBe(true);
  });

  test('the owner wins, through his own hold or the owner-wide one', () => {
    expect(holdingParty(both, false)).toBe('owner');
    expect(holdingParty({ owner: false, agent: true }, true)).toBe('owner');
    expect(holdingParty(NO_HOLDS, true)).toBe('owner');
  });

  test('an agent holds only when the owner does not, and none when nothing does', () => {
    expect(holdingParty({ owner: false, agent: true }, false)).toBe('agent');
    expect(holdingParty(NO_HOLDS, false)).toBeNull();
  });
});
