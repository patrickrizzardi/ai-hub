import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { claudeEffort, claudeModel } from './Claude';
import { AgentInputSchema, AgentUpdateSchema } from './Agent';

const base = {
  name: 'executor',
  definition: '',
  defaultModel: claudeModel.SONNET,
  defaultEffort: claudeEffort.MEDIUM,
};
const full = { ...base, roleIds: [], ruleIds: [], runbookIds: [], projectIds: [] };

// High tier (data integrity). Bug caught: an agent saved with an item both attached and excluded
// (the library tab could not say whether it is in), or an update that omits a list and silently
// clears roles or exclusions. Ids are stored as one canonical list.
const inputCases: Array<[name: string, body: Record<string, unknown>, ok: boolean]> = [
  ['no roles or exclusions: every existing agent', base, true],
  ['roles and exclusions', { ...base, roleIds: [2, 1], excludedRuleIds: [5] }, true],
  ['a rule attached and excluded', { ...base, ruleIds: [5], excludedRuleIds: [5] }, false],
  ['a runbook attached and excluded', { ...base, runbookIds: [3], excludedRunbookIds: [3] }, false],
  [
    'the same id as a rule and as an excluded runbook',
    { ...base, ruleIds: [3], excludedRunbookIds: [3] },
    true,
  ],
  ['role id 0', { ...base, roleIds: [0] }, false],
  ['role id not an integer', { ...base, roleIds: [1.5] }, false],
  ['501 roles', { ...base, roleIds: Array.from({ length: 501 }, (_, i) => i + 1) }, false],
];

describe('AgentInputSchema roles and exclusions', () => {
  test.each(inputCases)('%s', (_name, body, ok) => {
    expect(v.safeParse(AgentInputSchema, body).success).toBe(ok);
  });

  test('role ids are a unique ascending set', () => {
    const parsed = v.parse(AgentInputSchema, { ...base, roleIds: [3, 1, 3, 2] });
    expect(parsed.roleIds).toEqual([1, 2, 3]);
  });
});

describe('AgentUpdateSchema', () => {
  test.each([
    ['roleIds', {}],
    ['excludedRuleIds', {}],
    ['excludedRunbookIds', {}],
  ])('requires %s', (field) => {
    const body: Record<string, unknown> = { ...full, excludedRuleIds: [], excludedRunbookIds: [] };
    expect(v.safeParse(AgentUpdateSchema, body).success).toBe(true);
    delete body[field];
    expect(v.safeParse(AgentUpdateSchema, body).success).toBe(false);
  });

  test('refuses an item attached and excluded, at the excluded list', () => {
    const result = v.safeParse(AgentUpdateSchema, {
      ...full,
      ruleIds: [4],
      excludedRuleIds: [4],
      excludedRunbookIds: [],
    });
    expect(result.success).toBe(false);
    expect(result.issues?.[0]?.path?.[0]?.key).toBe('excludedRuleIds');
  });
});
