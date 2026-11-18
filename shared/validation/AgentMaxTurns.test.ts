import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { claudeEffort, claudeModel } from './Claude';
import {
  AgentInputSchema,
  AgentUpdateSchema,
  DEFAULT_MAX_TURNS,
  MAX_TURNS_MAX,
  MAX_TURNS_MIN,
} from './Agent';

const base = {
  name: 'executor',
  definition: '',
  defaultModel: claudeModel.SONNET,
  defaultEffort: claudeEffort.MEDIUM,
};
const full = { ...base, roleIds: [], ruleIds: [], runbookIds: [], projectIds: [] };
const updateBody = { ...full, excludedRuleIds: [], excludedRunbookIds: [] };

// High tier (validator; the cap bounds how long a run goes on). Bug caught: an unbounded or
// non-integer cap getting stored (0 would never start a run, 201 and beyond or NaN would defeat the
// bound), an off-by-one at either end, or a stored 1 or 200 refused.
const cases: Array<[name: string, maxTurns: unknown, ok: boolean]> = [
  ['null: the default', null, true],
  ['the lowest, 1', MAX_TURNS_MIN, true],
  ['the highest, 200', MAX_TURNS_MAX, true],
  ['the default, 50', DEFAULT_MAX_TURNS, true],
  ['0', 0, false],
  ['201', 201, false],
  ['negative', -1, false],
  ['a fraction', 1.5, false],
  ['NaN', Number.NaN, false],
  ['Infinity: no unlimited setting', Number.POSITIVE_INFINITY, false],
  ['a numeric string', '50', false],
];

describe('an agent turn cap', () => {
  test('the default is inside the bounds', () => {
    expect(DEFAULT_MAX_TURNS).toBeGreaterThanOrEqual(MAX_TURNS_MIN);
    expect(DEFAULT_MAX_TURNS).toBeLessThanOrEqual(MAX_TURNS_MAX);
  });

  test.each(cases)('create: %s', (_name, maxTurns, ok) => {
    expect(v.safeParse(AgentInputSchema, { ...full, maxTurns }).success).toBe(ok);
  });

  test.each(cases)('update: %s', (_name, maxTurns, ok) => {
    expect(v.safeParse(AgentUpdateSchema, { ...updateBody, maxTurns }).success).toBe(ok);
  });

  test('the refusal names the failure', () => {
    const issues = v.safeParse(AgentInputSchema, { ...full, maxTurns: 201 }).issues ?? [];
    expect(issues.map((issue) => issue.message)).toEqual([
      `The turn cap must be at most ${MAX_TURNS_MAX}`,
    ]);
  });

  test('left out: create takes null, update keeps what is stored', () => {
    expect(v.parse(AgentInputSchema, full).maxTurns).toBeNull();
    expect(v.parse(AgentUpdateSchema, updateBody).maxTurns).toBeUndefined();
  });
});
