import { expect, test } from 'bun:test';

import type { AgentOutcome } from '../../../shared/validation/Scheduler';
import { readClosingReply } from './outcome';
import { scheduledRunText } from './runText';

/*
 * readClosingReply: how a scheduled run's closing reply becomes its outcome and assumptions. Tier:
 * High (a parser of untrusted input; it decides what reaches the Inbox). Bugs caught: a misspelt or
 * invented outcome taken as one of the three, the template echoed back taken as an answer, an
 * earlier OUTCOME line in the body beating the closing one, the word "none" listed as an
 * assumption, a reply with no outcome line passing as nothing found, and a quiet run that ends
 * "Nothing found." read as unreported.
 */

test.each<[string, string, AgentOutcome | null, Array<string>]>([
  [
    'the form the hub asks for',
    'Found two stale branches.\n\nOUTCOME: Reported findings\nASSUMPTIONS:\n- main is the default branch\n- stale means 90 days',
    'reportedFindings',
    ['main is the default branch', 'stale means 90 days'],
  ],
  ['each outcome: nothing found', 'OUTCOME: Nothing found\nASSUMPTIONS: none', 'nothingFound', []],
  [
    'each outcome: made changes',
    'OUTCOME: Made changes\nASSUMPTIONS:\n1. fixed lint',
    'madeChanges',
    ['fixed lint'],
  ],
  [
    'any case and markdown emphasis',
    '**outcome:** MADE CHANGES\n**Assumptions:** none',
    'madeChanges',
    [],
  ],
  [
    'assumptions before the outcome stop at it',
    'ASSUMPTIONS:\n- one\nOUTCOME: Nothing found',
    'nothingFound',
    ['one'],
  ],
  [
    'the last OUTCOME line wins',
    'OUTCOME: Made changes\n...\nOUTCOME: Nothing found',
    'nothingFound',
    [],
  ],
  ['trailing full stop', 'OUTCOME: Nothing found.', 'nothingFound', []],
  ['trailing text', 'OUTCOME: Nothing found \u2014 all quiet', 'nothingFound', []],
  ['emphasis and punctuation', '**OUTCOME:** _reported findings_: two', 'reportedFindings', []],
  ['the value runs on from the outcome', 'OUTCOME: Nothing foundation', null, []],
  ['a later mention does not count', 'OUTCOME: No changes, made changes soon', null, []],
  ['an invented outcome is none', 'OUTCOME: Success\nASSUMPTIONS: none', null, []],
  [
    'the template echoed back is none',
    'OUTCOME: <exactly one of: Nothing found, Reported findings, Made changes>',
    null,
    [],
  ],
  ['no line at all', 'All done, nothing to report.', null, []],
  ['empty reply', '', null, []],
  ['a sentence with the word outcome is not a line', 'The outcome: was fine', null, []],
])('%s', (_name, reply, outcome, assumptions) => {
  expect(readClosingReply(reply)).toEqual({ outcome, assumptions });
});

// Bug: the brief the hub sends drifting from what the parser reads, so every run ends unreported.
test('the instructions the hub adds name the exact lines the parser reads', () => {
  const text = scheduledRunText({
    name: 'Nightly <b>',
    brief: 'Look for stale branches.',
    lastRunAt: null,
  });
  expect(text.startsWith('Look for stale branches.')).toBe(true);
  expect(text).toContain('OUTCOME:');
  expect(text).toContain('ASSUMPTIONS:');
  expect(text).toContain('do not ask any');
  expect(text).not.toContain('<b>');
  const filledIn = 'OUTCOME: Reported findings\nASSUMPTIONS:\n- none made';
  expect(readClosingReply(filledIn).outcome).toBe('reportedFindings');
});
