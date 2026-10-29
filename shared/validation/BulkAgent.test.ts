import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { BulkAgentRequestSchema } from './BulkAgent';

// High tier (data integrity; one request writes many agents). Bug caught: a bulk request that
// applies nothing, names no agent, names too many, or adds and removes the same item (whose result
// would depend on which the module applies first), reaching the transaction.
const cases: Array<[name: string, body: unknown, ok: boolean]> = [
  ['a model on one agent', { agentIds: [1], changes: { defaultModel: 'opus' } }, true],
  [
    'staged roles, rules and tools',
    {
      agentIds: [2, 1],
      changes: { roles: { add: [1] }, rules: { remove: [4] }, tools: { add: ['Bash'] } },
    },
    true,
  ],
  ['no agents', { agentIds: [], changes: { defaultModel: 'opus' } }, false],
  [
    '101 agents',
    { agentIds: Array.from({ length: 101 }, (_, i) => i + 1), changes: { defaultModel: 'opus' } },
    false,
  ],
  [
    '100 agents',
    { agentIds: Array.from({ length: 100 }, (_, i) => i + 1), changes: { defaultModel: 'opus' } },
    true,
  ],
  ['no changes at all', { agentIds: [1], changes: {} }, false],
  [
    'only empty staged lists',
    { agentIds: [1], changes: { roles: { add: [], remove: [] } } },
    false,
  ],
  [
    'a role added and removed',
    { agentIds: [1], changes: { roles: { add: [3], remove: [3] } } },
    false,
  ],
  [
    'a tool added and removed',
    { agentIds: [1], changes: { tools: { add: ['Bash'], remove: ['Bash'] } } },
    false,
  ],
  ['an unknown tool', { agentIds: [1], changes: { tools: { add: ['Nope'] } } }, false],
  ['an unknown model', { agentIds: [1], changes: { defaultModel: 'gpt' } }, false],
  [
    'an agent body in place of changes',
    { agentIds: [1], changes: { name: 'x', definition: 'y' } },
    false,
  ],
];

describe('BulkAgentRequestSchema', () => {
  test.each(cases)('%s', (_name, body, ok) => {
    expect(v.safeParse(BulkAgentRequestSchema, body).success).toBe(ok);
  });
});
