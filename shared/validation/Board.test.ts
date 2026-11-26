import { describe, expect, test } from 'bun:test';
import { boardHeldTools } from './Board';
import type { BoardScope, TaskStatus } from './Board';

// High tier (authorization: these tools are handed to the agent's sessions). Bug caught: a board
// setting that grants nothing (a grant holder that cannot see or move the cards it is allowed to),
// one that grants too much (move_task to an agent with only boardScope all, or reads to an agent with
// neither), or a tool listed twice or with an unstable reason when both settings hold it.
const cases: Array<
  [
    name: string,
    boardScope: BoardScope,
    grants: Array<TaskStatus>,
    boardAdmin: boolean,
    held: Array<string>,
  ]
> = [
  ['neither: reach and no grants', 'reach', [], false, []],
  [
    'grants only',
    'reach',
    ['needsReview'],
    false,
    [
      'mcp__hub__move_task by grants',
      'mcp__hub__read_board by grants',
      'mcp__hub__read_task by grants',
    ],
  ],
  [
    'scope all only',
    'all',
    [],
    false,
    ['mcp__hub__read_board by scope', 'mcp__hub__read_task by scope'],
  ],
  [
    'both: each tool once, the reads held by scope',
    'all',
    ['backlog', 'blocked'],
    false,
    [
      'mcp__hub__move_task by grants',
      'mcp__hub__read_board by scope',
      'mcp__hub__read_task by scope',
    ],
  ],
  [
    'admin only: reads and update_task, no move_task',
    'reach',
    [],
    true,
    [
      'mcp__hub__read_board by admin',
      'mcp__hub__read_task by admin',
      'mcp__hub__update_task by admin',
    ],
  ],
  [
    'admin with scope all and a grant: each tool once',
    'all',
    ['blocked'],
    true,
    [
      'mcp__hub__move_task by grants',
      'mcp__hub__read_board by scope',
      'mcp__hub__read_task by scope',
      'mcp__hub__update_task by admin',
    ],
  ],
];

describe('boardHeldTools', () => {
  test.each(cases)('%s', (_name, boardScope, grants, boardAdmin, held) => {
    expect(
      boardHeldTools({ boardScope, grants, boardAdmin }).map(({ tool, by }) => `${tool} by ${by}`),
    ).toEqual(held);
  });
});
