import { expect, test } from 'bun:test';

import type { SessionView } from '../api/types';
import { contextLabel, previewOf, stepLine, treeNodes } from './present';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A session row: `id` 1..n, dispatched by `parent`, listed in id order like the server lists them. */
const session = (id: number, parent: number | null, title: string): SessionView => ({
  id: uuid(id),
  agentId: 1,
  projectId: null,
  title,
  parentSessionId: parent === null ? null : uuid(parent),
  contextTokens: null,
  contextWindow: null,
  mode: 'work',
  createdAt: `2026-11-10T12:00:${String(id).padStart(2, '0')}.000Z`,
  updatedAt: '2026-11-10T12:00:00.000Z',
  state: 'idle',
  lastOutcome: 'finished',
  lastRunAt: null,
  runCount: 1,
  asking: false,
  askingOwner: false,
  ownerWait: null,
  agentsRunning: 0,
  active: false,
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  dispatched: false,
  verifiesTaskId: null,
  observes: null,
  hubVerifier: null,
  noProject: false,
  retired: false,
  replacedBySessionId: null,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
});

// Bug: a folded row's preview shows markdown's marks ("## Plan", "- **step**") or a blank first line, so the one line the pane shows reads as noise or nothing. Tier: High (a formatter).
test.each([
  ['empty text', '', ''],
  ['only blank lines', '\n\n  \n', ''],
  ['leading blank lines skipped', '\n\nFirst real line\nsecond', 'First real line'],
  ['heading mark dropped', '## Findings\n\nbody', 'Findings'],
  ['bullet and emphasis dropped', '- **Bold** step with `code`', 'Bold step with code'],
  ['numbered item dropped', '12. Twelfth item', 'Twelfth item'],
  ['quote mark dropped', '> quoted', 'quoted'],
  ['a mark mid-line stays', 'C# and 3. are text here', 'C# and 3. are text here'],
])('previewOf: %s', (_, text, preview) => {
  expect(previewOf(text)).toBe(preview);
});

// Bug: the context figure rounds the share wrongly or prints raw token counts, so the pane and the card disagree with the session list. Tier: High (a formatter).
test.each([
  ['rounds the share', { percent: 61.6, used: 123_456, max: 200_000 }, '62% · 123k / 200k'],
  ['a window not yet filled', { percent: 0, used: 0, max: 1_000_000 }, '0% · 0 / 1000k'],
  ['a small count stays whole', { percent: 0.4, used: 812, max: 200_000 }, '0% · 812 / 200k'],
])('contextLabel: %s', (_, fill, label) => {
  expect(contextLabel(fill)).toBe(label);
});

// Bug: the tree arrives in creation order, so an agent dispatched late by an early agent was drawn under another agent's children, reading as that agent's dispatch. Tier: Medium (the sidebar's tree).
test('treeNodes draws each agent under the one that dispatched it, whatever order the rows arrive in', () => {
  const rows = [
    session(1, null, 'Software Architect'),
    session(2, 1, 'Library Architect'),
    session(3, 2, 'Rule Author'),
    session(4, 1, 'Backend Engineer'),
  ];
  const nodes = treeNodes(rows, 0, (row) => row.title ?? '', { liveOf: () => undefined });
  expect(nodes.map((node) => [node.task, node.depth])).toEqual([
    ['Software Architect', 0],
    ['Library Architect', 1],
    ['Rule Author', 2],
    ['Backend Engineer', 1],
  ]);

  const lateChild = treeNodes(
    [...rows, session(5, 2, 'Rule Reviewer')],
    0,
    (row) => row.title ?? '',
    { liveOf: () => undefined },
  );
  expect(lateChild.map((node) => node.task)).toEqual([
    'Software Architect',
    'Library Architect',
    'Rule Author',
    'Rule Reviewer',
    'Backend Engineer',
  ]);
});

// Tier: Low (what the Agents panel shows for a hand-off); the mockup draws both rows.
// Bug: a hub verifier row read as an ordinary agent, so Chief could not tell the hub's checks of his card from the agents he dispatched. Tier: Low (a label).
test('treeNodes names a hub verifier by its lens', () => {
  const verifier: SessionView = {
    ...session(3, 2, 'Code Verifier'),
    state: 'running',
    hubVerifier: { lens: 'code' },
  };
  const rows = [session(1, null, 'Chief chat'), session(2, 1, 'Lead'), verifier];
  const nodes = treeNodes(rows, 0, (row) => row.title ?? '', { liveOf: () => undefined });
  expect(nodes.map((node) => [node.name, node.depth])).toEqual([
    ['Chief chat', 0],
    ['Lead', 1],
    ['Code Verifier (hub verifier · code)', 2],
  ]);
});

test('treeNodes shows a handing-off row, and a handed-off row with its successor right under it', () => {
  const rows = [
    session(1, null, 'Software Architect'),
    session(2, 1, 'Backend Engineer'),
    session(3, 1, 'Library Architect'),
    session(4, 1, 'Backend Engineer, fresh'),
  ];
  const old = rows[1];
  const successor = rows[3];
  if (old === undefined || successor === undefined) {
    throw new Error('rows missing');
  }
  rows[1] = { ...old, replacedBySessionId: successor.id };
  const nodes = treeNodes(rows, 60_000, (row) => row.title ?? '', {
    liveOf: () => undefined,
    handingOffSince: (row) => (row.id === rows[2]?.id ? 24_000 : null),
  });
  expect(nodes.map((node) => [node.task, node.status, node.step])).toEqual([
    ['Software Architect', 'done', 'Done'],
    ['Backend Engineer', 'done', 'Handed off · continued below'],
    ['Backend Engineer, fresh', 'done', 'Done'],
    ['Library Architect', 'running', '⇢ Handing off · writing its note · 0:36'],
  ]);
});

// Bug: a paused session is idle with an outcome, so its step line read "Done · 6m ago" while it was only paused. Tier: High (a formatter the filter's rows rest on).
test.each([
  ['paused reads Paused, not its outcome', { pause: 'paused' as const }, '⏸ Paused'],
  [
    'paused with no outcome still reads Paused',
    { pause: 'paused' as const, lastOutcome: null },
    '⏸ Paused',
  ],
  [
    'asking wins over paused',
    { pause: 'paused' as const, asking: true },
    '? Asked a question, waiting for an answer',
  ],
  [
    'asking Chief wins over paused',
    { pause: 'paused' as const, askingOwner: true },
    '? Asked you a question, waiting for your answer',
  ],
  [
    'a back brief waiting for approval wins over paused',
    { pause: 'paused' as const, mode: 'brief' as const },
    '⏸ Back brief ready, waiting for approval',
  ],
  [
    'pausing keeps the running line',
    { pause: 'pausing' as const, state: 'running' as const },
    '▸ Working',
  ],
  ['not paused reads its outcome', { lastOutcome: 'stopped' as const }, 'Stopped'],
  // Bug: a hand-off cancels the old run, which the row records as stopped, so the dispatch card read "Stopped" for a session that handed off. Tier: High (same formatter).
  [
    'a handed-off session reads Handed off though its run was stopped',
    { lastOutcome: 'stopped' as const, replacedBySessionId: uuid(2) },
    'Handed off',
  ],
])('stepLine: %s', (_, change, line) => {
  expect(stepLine({ ...session(1, null, 'Agent'), ...change }, 0, undefined, 0)).toBe(line);
});
