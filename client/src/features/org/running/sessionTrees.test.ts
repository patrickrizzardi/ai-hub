import type { SessionView } from '@/features/sessions/api/types';
import { expect, test } from 'bun:test';

import { buildTrees } from './sessionTrees';

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A session row: `id` 1..n, in `project` (null for none), dispatched by `parent`, created in id order. */
const session = (
  id: number,
  project: number | null,
  parent: number | null,
  mode: SessionView['mode'] = 'work',
): SessionView => ({
  id: uuid(id),
  agentId: 1,
  projectId: project,
  title: `session ${id}`,
  parentSessionId: parent === null ? null : uuid(parent),
  contextTokens: null,
  contextWindow: null,
  mode,
  createdAt: `2026-10-30T12:00:${String(id).padStart(2, '0')}.000Z`,
  updatedAt: '2026-10-30T12:00:00.000Z',
  state: 'running',
  lastOutcome: null,
  lastRunAt: null,
  runCount: 1,
  asking: false,
  stale: false,
  staleItems: [],
  pause: 'none',
  handedTo: null,
  noProject: false,
});

const ids = (...ns: Array<number>): Array<string> => ns.map(uuid);

// Bug: a wrong lead (the user's own agent, a worker, a second tree missing) draws the wrong chart,
// or puts a session under a lead it does not belong to. Tier: High (the lead rule is the chart's
// whole structure, pure and table-driven).
const rows: Array<[string, Array<SessionView>, Array<{ lead: number; members: Array<number> }>]> = [
  [
    'a session with no project is never a lead, and is no tree',
    [session(1, null, null), session(2, null, 1)],
    [],
  ],
  [
    'a project session started by you leads, with its same-project workers below',
    [session(1, 7, null), session(2, 7, 1), session(3, 7, 2)],
    [{ lead: 1, members: [1, 2, 3] }],
  ],
  [
    'a lead dispatched by your projectless agent heads a tree, the agent above it is left out',
    [session(1, null, null), session(2, 7, 1), session(3, 7, 2)],
    [{ lead: 2, members: [2, 3] }],
  ],
  [
    'two concurrent leads in one project are two trees',
    [session(1, null, null), session(2, 7, 1), session(3, 7, 1), session(4, 7, 3)],
    [
      { lead: 2, members: [2] },
      { lead: 3, members: [3, 4] },
    ],
  ],
  [
    'nested cross-project dispatch: each crossing heads its own tree, even back into the first project',
    [
      session(1, 7, null),
      session(2, 7, 1),
      session(3, 8, 2),
      session(4, 8, 3),
      session(5, 7, 1),
      session(6, 7, 4),
    ],
    [
      { lead: 1, members: [1, 2, 5] },
      { lead: 6, members: [6] },
      { lead: 3, members: [3, 4] },
    ],
  ],
  [
    'a project session dispatched by a projectless session inside a project is a lead again',
    [session(1, 7, null), session(2, null, 1), session(3, 7, 2)],
    [
      { lead: 1, members: [1] },
      { lead: 3, members: [3] },
    ],
  ],
  [
    'a session whose dispatcher is not in the list reads as undispatched',
    [session(2, 7, 99), session(3, 7, 2)],
    [{ lead: 2, members: [2, 3] }],
  ],
];

test.each(rows)('buildTrees: %s', (_name, sessions, expected) => {
  const trees = buildTrees(sessions).map((tree) => ({
    lead: tree.leadId,
    members: tree.nodes.map((node) => node.session.id),
  }));
  expect(trees).toEqual(expected.map((e) => ({ lead: uuid(e.lead), members: ids(...e.members) })));
});

// Bug: a consult question's session drawn on a delegate line (wrong colour, wrong side of the tree).
// Tier: High (same pure structure; one case for the line a node hangs off).
test('buildTrees: a consult session hangs off its asker by a consult line', () => {
  const [tree] = buildTrees([session(1, 7, null), session(2, 7, 1, 'consult'), session(3, 7, 1)]);
  expect(tree?.nodes.map((node) => [node.session.id, node.via, node.parentId])).toEqual([
    [uuid(1), null, null],
    [uuid(2), 'consult', uuid(1)],
    [uuid(3), 'delegate', uuid(1)],
  ]);
});
