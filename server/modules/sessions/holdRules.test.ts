import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { assertProperty } from '../../../shared/utils/assertProperty';
import { holdingParty, isHeld, NO_HOLDS, placeHold, releaseHold } from './holdRules';
import type { HoldFlags, Holder, Release } from './holdRules';

/*
 * Who may hold and who may release a session (holdRules.ts): they decide whether an agent runs.
 */

const both = { owner: true, agent: true };

const sameFlags = (first: HoldFlags, second: HoldFlags): boolean =>
  first.owner === second.owner && first.agent === second.agent;

const holdFlags = fc.record({ owner: fc.boolean(), agent: fc.boolean() });
const holder = fc.constantFrom<Holder>('owner', 'agent');
const release = fc.constantFrom<Release>('agent', 'owner', 'killByOwner', 'killByAgent');

const RELEASED_BY: Record<Release, ReadonlyArray<Holder>> = {
  agent: ['agent'],
  killByAgent: ['agent'],
  owner: ['owner', 'agent'],
  killByOwner: ['owner', 'agent'],
};

describe('placeHold and releaseHold', () => {
  test('High: placing a hold that clears the other party’s hold or does not stand, or is not idempotent', () => {
    assertProperty(
      fc.property(holdFlags, holder, (flags, by) => {
        const placed = placeHold(flags, by);
        const other: Holder = by === 'owner' ? 'agent' : 'owner';
        return (
          placed[by] && placed[other] === flags[other] && sameFlags(placeHold(placed, by), placed)
        );
      }),
    );
  });

  test('High: a release that changes a hold it may not release, sets a hold, or releases an agent’s resume past the owner’s hold (bug: an agent’s resume starting a session the owner holds, a Resume all that leaves an agent’s hold standing (it releases both), or a Kill leaving a hold the killer may release)', () => {
    assertProperty(
      fc.property(holdFlags, release, (flags, by) => {
        const left = releaseHold(flags, by);
        const mayRelease = RELEASED_BY[by];
        const keepsOthers = (['owner', 'agent'] as const).every((party) =>
          mayRelease.includes(party) ? !left[party] : left[party] === flags[party],
        );
        const idempotent = sameFlags(releaseHold(left, by), left);
        const ownerStillHolds =
          by === 'agent' || by === 'killByAgent' ? left.owner === flags.owner : true;
        return keepsOthers && idempotent && ownerStillHolds;
      }),
    );
  });
});

describe('isHeld and holdingParty', () => {
  test('High: held while either hold stands (bug: an agent’s resume starting a session the owner holds)', () => {
    expect(isHeld(NO_HOLDS)).toBe(false);
    expect(isHeld({ owner: true, agent: false })).toBe(true);
    expect(isHeld({ owner: false, agent: true })).toBe(true);
  });

  test('High: the owner wins, through his own hold or the owner-wide one (bug: an agent’s resume starting a session the owner holds)', () => {
    expect(holdingParty(both, false)).toBe('owner');
    expect(holdingParty({ owner: false, agent: true }, true)).toBe('owner');
    expect(holdingParty(NO_HOLDS, true)).toBe('owner');
  });

  test('High: an agent holds only when the owner does not, and none when nothing does', () => {
    expect(holdingParty({ owner: false, agent: true }, false)).toBe('agent');
    expect(holdingParty(NO_HOLDS, false)).toBeNull();
  });
});
