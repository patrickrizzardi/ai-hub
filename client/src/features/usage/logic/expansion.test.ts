import type {
  ChatUsageDetail,
  PlanUsageDetail,
  TaskUsageDetail,
} from '@shared/validation/UsageStats';
import { expect, test } from 'bun:test';

import { chatSections, planSections, taskSections } from './expansion';

const line = {
  agentName: 'executor',
  model: 'opus',
  effort: 'high',
  tokens: 1_000,
  secs: 60,
  live: false,
} as const;

// High tier (the builders behind every expansion): a tree out of order, a round attached to the
// wrong heading or a finding lost would put wrong figures under a row the user opened.
test('a chat keeps the server order and depth, names the card and round, and chips a verdict', () => {
  const detail: ChatUsageDetail = {
    key: 'root',
    lines: [
      { ...line, sessionId: 'r', parentSessionId: null, depth: 0, task: null, verification: null },
      {
        ...line,
        sessionId: 'v',
        agentName: 'code-reviewer',
        parentSessionId: 'r',
        depth: 1,
        task: { id: 7, title: 'Save returns the full row' },
        verification: { round: 2, verdict: 'fail', findings: 3 },
      },
      {
        ...line,
        sessionId: 'x',
        agentName: null,
        model: null,
        effort: null,
        live: true,
        parentSessionId: 'v',
        depth: 2,
        task: null,
        verification: null,
      },
    ],
  };
  const [section] = chatSections(detail);
  expect(section?.head).toBeNull();
  expect(section?.lines.map((one) => [one.depth, one.name, one.note, one.chip?.label])).toEqual([
    [0, 'executor', null, undefined],
    [1, 'code-reviewer', 'Save returns the full row, round 2', '3 findings'],
    [2, 'No agent', null, 'Running'],
  ]);
  expect(section?.lines[2]?.agent).toBeNull();
});

test('a task shows its worker, then one section per round with the verifier’s findings listed under its line', () => {
  const run = { ...line, agentName: 'ux', live: false };
  const detail: TaskUsageDetail = {
    key: '7',
    workers: [{ ...line, sessionId: 'w' }],
    rounds: [
      {
        round: 1,
        runs: [{ ...run, sessionId: 'a', verdict: 'fail', findings: ['No label', 'No focus'] }],
      },
      {
        round: 2,
        runs: [
          { ...run, sessionId: 'b', verdict: 'pass', findings: [] },
          { ...run, sessionId: 'c', verdict: null, findings: [], live: true },
          { ...run, sessionId: 'd', verdict: 'none', findings: ['The session could not start'] },
        ],
      },
    ],
  };
  const sections = taskSections(detail, 2);
  expect(sections.map((one) => [one.head, one.lines.length])).toEqual([
    ['Worker', 1],
    ['Round 1', 1],
    ['Round 2', 3],
  ]);
  expect(sections[0]?.lines[0]?.note).toBe('one session across 2 rounds');
  expect(sections[1]?.lines[0]?.chip).toEqual({ label: '2 findings', tone: 'warn', live: false });
  expect(sections[1]?.lines[0]?.findings).toEqual(['No label', 'No focus']);
  expect(sections[2]?.lines.map((one) => one.chip?.label)).toEqual([
    'Passed',
    'Running',
    undefined,
  ]);
  // a run that ended without a verdict records why, and that is not a finding to list
  expect(sections[2]?.lines[2]?.findings).toEqual([]);
  // two workers carry no "one session" claim
  const two = taskSections(
    { ...detail, workers: [detail.workers[0]!, { ...line, sessionId: 'w2' }] },
    2,
  );
  expect(two[0]?.head).toBe('Workers');
  expect(two[0]?.lines[0]?.note).toBeNull();
});

test('a plan lists its planning chats then its open tasks; a done task carries no chip', () => {
  const detail: PlanUsageDetail = {
    key: '1',
    chats: [{ sessionId: 's', name: 'Usage page planning', sequence: 'rapid', tokens: 5, secs: 6 }],
    tasks: [
      { id: 1, title: 'Done one', rounds: 1, tokens: 3, secs: 4, status: 'done', blockedBy: null },
      {
        id: 2,
        title: 'Stuck',
        rounds: 0,
        tokens: 2,
        secs: 1,
        status: 'blocked',
        blockedBy: 'patrick',
      },
    ],
  };
  const sections = planSections(detail);
  expect(sections.map((one) => one.head)).toEqual(['Its chats', 'Tasks']);
  expect(sections[0]?.lines[0]?.note).toBe('rapid planning');
  expect(sections[1]?.lines.map((one) => [one.note, one.chip?.label])).toEqual([
    ['1 round', undefined],
    [null, 'Needs you'],
  ]);
  // no chats: no empty heading
  expect(planSections({ ...detail, chats: [] }).map((one) => one.head)).toEqual(['Tasks']);
});
