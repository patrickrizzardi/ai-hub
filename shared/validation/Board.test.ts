import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { boardHeldTools, ClaimSchema } from './Board';
import { CLAIM_EVIDENCE_MAX } from './ClaimEvidence';
import type { BoardScope, TaskStatus } from './Board';

// High tier (authorization: these tools are handed to the agent's sessions). Bug caught: a board
// setting that grants nothing (a grant holder that cannot see or move the cards it is allowed to),
// one that grants too much (move_task to an agent with only boardScope all, or reads to an agent with
// neither), or a tool listed twice or with an unstable reason when both settings hold it.
const cases: Array<
  [name: string, boardScope: BoardScope, grants: Array<TaskStatus>, held: Array<string>]
> = [
  ['neither: reach and no grants', 'reach', [], []],
  [
    'grants only',
    'reach',
    ['needsReview'],
    [
      'mcp__hub__move_task by grants',
      'mcp__hub__read_board by grants',
      'mcp__hub__read_task by grants',
    ],
  ],
  ['scope all only', 'all', [], ['mcp__hub__read_board by scope', 'mcp__hub__read_task by scope']],
  [
    'both: each tool once, the reads held by scope',
    'all',
    ['backlog', 'blocked'],
    [
      'mcp__hub__move_task by grants',
      'mcp__hub__read_board by scope',
      'mcp__hub__read_task by scope',
    ],
  ],
];

describe('boardHeldTools', () => {
  test.each(cases)('%s', (_name, boardScope, grants, held) => {
    expect(
      boardHeldTools({ boardScope, grants }).map(({ tool, by }) => `${tool} by ${by}`),
    ).toEqual(held);
  });
});

// Medium tier. Bug caught: a claim's evidence cut at the old 2,000 characters (a worker's test
// output refused), the new 4,000 not enforced, or the criterion's own 2,000 limit moved with it.
describe('ClaimSchema limits', () => {
  test.each([
    ['evidence at the limit', 'criterion', 'x'.repeat(CLAIM_EVIDENCE_MAX), true],
    ['evidence one past the limit', 'criterion', 'x'.repeat(CLAIM_EVIDENCE_MAX + 1), false],
    ['criterion at its own 2,000', 'x'.repeat(2000), 'proof', true],
    ['criterion one past its own 2,000', 'x'.repeat(2001), 'proof', false],
  ])('%s', (_name, criterion, evidence, accepted) => {
    expect(v.safeParse(ClaimSchema, { criterion, evidence }).success).toBe(accepted);
  });
});
