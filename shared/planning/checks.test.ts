import { describe, expect, test } from 'bun:test';
import { objectiveProblem, unknownsProblem } from './checks';
import { routeOf } from './route';

/*
 * The routing answers' pure checks and the route rule (High tier: validators an agent's lazy answer
 * must not pass, and the rule that decides whether work gets a plan at all). The checks that read
 * the owner's messages or a workspace are tested through the tools (server/test/plan-tools.test.ts).
 */

describe('checks', () => {
  const exit = (does: string) => ({
    youCanNow: 'read the board',
    exitTest: { who: 'the owner', does },
  });

  // Bug caught: an unknown with nothing searched passing, so a spike is planned for an answer that
  // already exists; "none" passing with no evidence that nothing is unknown (the decoy run let a real
  // unknown through that way); a statement passing as a question; an exit test with no action passing; an
  // answer with both or neither of its alternatives passing.
  test.each([
    [
      'an unknown with a search passes',
      unknownsProblem({
        items: [{ question: 'Does it scale?', searched: [{ where: 'docs', what: 'scaling' }] }],
      }),
      null,
    ],
    [
      'an unknown with no search is refused',
      unknownsProblem({ items: [{ question: 'Does it scale?', searched: [] }] }),
      'names no search',
    ],
    [
      'an unknown that is not a question is refused',
      unknownsProblem({
        items: [{ question: 'It may not scale', searched: [{ where: 'code', what: 'x' }] }],
      }),
      'not a question',
    ],
    ['an empty unknowns list is not none', unknownsProblem({ items: [] }), 'not none'],
    ['none with no search is refused', unknownsProblem({ none: true }), 'names no search'],
    [
      'none with an empty search is refused',
      unknownsProblem({ none: true, searched: [] }),
      'names no search',
    ],
    [
      'none with a search passes',
      unknownsProblem({
        none: true,
        searched: [{ where: 'code', what: 'every caller of the writer' }],
      }),
      null,
    ],
    [
      'none and items together are refused',
      unknownsProblem({ none: true, items: [] }),
      'exactly one',
    ],
    [
      'an exit test naming an action passes',
      objectiveProblem({ deliverables: [exit('opens the board and sees the card')] }),
      null,
    ],
    [
      'an exit test with no action is refused',
      objectiveProblem({ deliverables: [exit('it works')] }),
      'does not name an action',
    ],
    ['an objective with neither field is refused', objectiveProblem({}), 'exactly one'],
  ] as const)('%s', (_name, problem, expected) => {
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toContain(expected);
  });
});

describe('the route', () => {
  const one = { youCanNow: 'x', exitTest: { who: 'w', does: 'does a thing' } };
  const base = {
    R1: { kind: 'build' },
    R2: { deliverables: [one] },
    R4: { areas: [{ system: 'board' }], agents: 1 },
    R5: { none: true },
    R6: { none: true },
  };
  const unknown = { items: [{ question: 'q?', searched: [{ where: 'docs', what: 'x' }] }] };
  const data = { items: [{ what: 'rewrites rows', kind: 'data' }] };
  const areas = (n: number) => ({
    areas: Array.from({ length: n }, (_, i) => ({ system: `s${i}` })),
    agents: 1,
  });

  // Bug caught: work that needs a plan routed to a bare card (an unknown, a second area or agent,
  // anything hard to undo); small work forced through a plan; large hard-to-undo work, several
  // deliverables or an unclear problem not routed to the styles the decisions doc names; a
  // non-build kind planned as a build.
  test.each([
    ['one area, one agent, nothing open: a card', {}, 'card', true],
    ['an unknown: rapid', { R6: unknown }, 'rapid', true],
    ['a second agent: rapid', { R4: { areas: [{ system: 'b' }], agents: 2 } }, 'rapid', true],
    ['hard to undo but small: rapid', { R5: data }, 'rapid', true],
    ['large but easy to undo: rapid', { R4: areas(6) }, 'rapid', true],
    ['large and hard to undo: mdmp', { R4: areas(6), R5: data }, 'mdmp', false],
    ['several deliverables: strategic', { R2: { deliverables: [one, one] } }, 'strategic', false],
    ['an unclear problem: strategic', { R2: { unclear: 'who hurts?' } }, 'strategic', false],
    [
      'a question with an unknown: research',
      { R1: { kind: 'question' }, R6: unknown },
      'research',
      false,
    ],
  ] as const)('%s', (_name, change, route, built) => {
    expect(routeOf({ ...base, ...change })).toMatchObject({ route, built });
  });

  test('a missing routing answer routes nowhere yet', () => {
    expect(routeOf({ ...base, R6: undefined })).toBeNull();
  });
});
