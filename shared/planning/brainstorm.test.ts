import { describe, expect, test } from 'bun:test';
import { citeProblem, pathsNamed, probeProblem } from './brainstorm';
import type { StoredProbe } from './brainstorm';
import { approachNamed } from './checkpoint';

/*
 * The brainstorm's validators and parsers (High tier: they decide whether words count as the
 * owner's and whether the planner pushed back), table-driven over their edges.
 */

const CHALLENGE = 'This leaves out who reads the board on a phone at night';
const WAITING: StoredProbe = {
  form: 'ownerNote',
  words: 'The board shows every card I own',
  settled: true,
  pendingChallenge: true,
};

describe('a probe answer before any lookup', () => {
  test.each([
    [
      'a quote with a challenge',
      { quote: 'ship the board today', challenge: CHALLENGE },
      false,
      null,
      null,
    ],
    [
      'a probe quote with no challenge',
      { quote: 'ship the board today' },
      false,
      null,
      'Add your challenge',
    ],
    ['a bank quote with no challenge', { quote: 'ship the board today' }, true, null, null],
    ['a quote of two words', { quote: 'ship it', challenge: CHALLENGE }, false, null, 'at least 3'],
    [
      'a short challenge',
      { quote: 'ship the board today', challenge: 'Too vague' },
      false,
      null,
      'at least 8 words',
    ],
    [
      "a challenge that is the owner's words said back",
      {
        quote: 'ship the board today to every owner on the team',
        challenge: 'ship the board today to every owner on the team',
      },
      false,
      null,
      "repeats the owner's answer",
    ],
    ['a proposal', { proposal: 'The board shows my cards' }, false, null, null],
    [
      'a proposal with a challenge',
      { proposal: 'x', challenge: CHALLENGE },
      false,
      null,
      'comes after',
    ],
    [
      'a quote and a proposal',
      { quote: 'ship the board today', proposal: 'x' },
      false,
      null,
      'not quote and proposal',
    ],
    ['nothing', {}, false, null, 'exactly one'],
    [
      'a challenge alone with nothing waiting',
      { challenge: CHALLENGE },
      false,
      null,
      'only a question the owner has just answered',
    ],
    [
      'a challenge alone on the owner answer waiting for it',
      { challenge: CHALLENGE },
      false,
      WAITING,
      null,
    ],
  ] as const)(
    "High: %s (bug: a probe's quote standing with no challenge, or a challenge that only says the owner's words back, so the planner never pushes back; a challenge alone taken while nothing waits for it, so it stands on no owner's answer; two forms at once; a challenge sent with a card ask, before the owner answered; a bank question refused a quote without a challenge. Past eight cases: each row is its own rule of the probe's contract (the form, the quote's length, the challenge required, forbidden, too short or said back, and the gate on a challenge alone), and none of them repeats another's)",
    (_name, answer, bank, pending, why) => {
      const got = probeProblem(answer, { bank, pending });
      if (why === null) expect(got).toBeNull();
      else expect(got).toContain(why);
    },
  );
});

describe("a later answer citing the owner's brainstorm words", () => {
  const owner = {
    B3: { form: 'ownerNote', words: 'I will know when half the cards close in a week' },
  };
  const opinion = { B3: { form: 'opinion', words: 'half the cards close in a week' } };

  test.each([
    ['owner words and nothing cited', owner, [], 'copy the part this answer rests on'],
    ['owner words cited exactly', owner, ['half the cards close in a week'], null],
    ['words the owner never wrote', owner, ['every card closes in a day'], 'is not in the owner'],
    ['a cite too short to be a quote', owner, ['the cards'], 'too short'],
    [
      "the planner's accepted opinion, cited",
      opinion,
      ['half the cards close in a week'],
      'holds no answer',
    ],
    ['no brainstorm answer, nothing cited', {}, [], null],
  ] as const)(
    "High: %s (bug: a measure the planner invented accepted while the owner said how they will know, words the owner never wrote passing as theirs, a planner's opinion cited as the owner's words, and a session with no brainstorm (opened before it existed) refused for citing nothing)",
    (_name, answered, cited, why) => {
      const got = citeProblem(answered, 'B3', cited, 'measures[].owner');
      if (why === null) expect(got).toBeNull();
      else expect(got).toContain(why);
    },
  );
});

describe("the owner's pick in a note", () => {
  const approach = {
    approaches: [
      { name: 'One write', tradeoffs: 'simple' },
      { name: 'Two writes', tradeoffs: 'safer' },
    ],
    recommend: 'One write',
    why: 'w',
  };
  test.each([
    ['names one approach', 'Go with two writes please', 'Two writes'],
    ['names none', 'Neither, batch them', null],
    ['names both', 'One write, then two writes later', null],
    ['names one inside another word', 'Two writesmith', null],
  ] as const)(
    "High: %s (bug: a note read as picking an approach it names only inside another word, or one naming two approaches read as a pick of either, so the owner's choice is made for them)",
    (_name, note, pick) => {
      expect(approachNamed(approach, note)).toBe(pick);
    },
  );
});

describe("the paths an owner's out-of-scope answer names", () => {
  test.each([
    [
      'a path with a trailing full stop',
      'Do not touch server/modules/auth.',
      ['server/modules/auth'],
    ],
    ['a folder with a trailing slash', 'Leave client/src/ alone', ['client/src']],
    ['no path', 'Nothing about billing or auth', []],
  ] as const)(
    'High: %s (bug: a path the owner ruled out not found (a trailing slash or full stop kept on it), or plain words taken for a path, so a card is refused for touching nothing the owner named)',
    (_name, text, paths) => {
      expect(pathsNamed(text)).toEqual([...paths]);
    },
  );
});
