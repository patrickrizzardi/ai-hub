import type { SessionView } from '@/features/sessions/api/types';
import { expect, test } from 'bun:test';

import { buildChiefs, buildLinks, buildTrees, orderByActivity, projectLeads } from './sessionTrees';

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

/** A session with no project, as the hub marks it, dispatched (or asked, in `consult` mode) by `parent`. */
const noProject = (
  id: number,
  parent: number | null,
  mode: SessionView['mode'] = 'work',
): SessionView => ({
  ...session(id, null, parent, mode),
  noProject: true,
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
    'a no-project child of a project session is in that tree, with the sessions it started',
    [session(1, 7, null), noProject(2, 1), noProject(3, 2)],
    [{ lead: 1, members: [1, 2, 3] }],
  ],
  [
    'a no-project session with a project dispatcher and leads below stays in its dispatcher tree, the leads head their own',
    [session(1, 7, null), noProject(2, 1), session(3, 8, 2)],
    [
      { lead: 1, members: [1, 2] },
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

// Bug: a project's Sessions tab that lists only what the owner started hides every lead an agent
// dispatched into it, or lists anything below the highest session of the project (a dispatch of its
// own, or a later session of the chain that comes back into it) or a verifier as a row. Chief's
// rule: a session shows when it is in the project and no dispatcher above it, retired ones included,
// is. Tier: High (pure row selection, table-driven).
const leadRows: Array<[string, Array<SessionView>, Array<number>]> = [
  [
    'a chief of staff with no project dispatching into the project: one row, the dispatch',
    [noProject(1, null), session(2, 7, 1)],
    [2],
  ],
  [
    'a session started in the project is a row, its same-project dispatches are not',
    [session(1, 7, null), session(2, 7, 1), session(3, 7, 2)],
    [1],
  ],
  [
    'two concurrent leads are two rows, oldest first',
    [noProject(1, null), session(3, 7, 1), session(2, 7, 1)],
    [2, 3],
  ],
  [
    'a consult that crossed into the project is a row',
    [session(1, 8, null), session(2, 7, 1, 'consult')],
    [2],
  ],
  [
    'a chain project 7, project 8, project 7: only the first shows',
    [session(1, 7, null), session(2, 8, 1), session(3, 7, 2)],
    [1],
  ],
  [
    'a chain project 7, no project, project 7: only the first shows',
    [session(1, 7, null), noProject(2, 1), session(3, 7, 2)],
    [1],
  ],
  [
    'a project 7 session under a project 8 parent under a no-project parent shows, its dispatch back into 8 and 7 does not',
    [noProject(1, null), session(2, 8, 1), session(3, 7, 2), session(4, 8, 3), session(5, 7, 4)],
    [3],
  ],
  [
    'a retired project 7 parent still hides what it dispatched',
    [{ ...session(1, 7, null), retired: true }, session(2, 8, 1), session(3, 7, 2)],
    [1],
  ],
  [
    'a project 7 session with a project 8 parent retired and out of the rows shows',
    [session(2, 7, 1)],
    [2],
  ],
  [
    'a verifier session is hidden',
    [session(1, 7, null), { ...session(2, 7, null), verifiesTaskId: 40 }],
    [1],
  ],
  [
    "another project's leads and a session with no project are not rows",
    [session(1, 8, null), noProject(2, null)],
    [],
  ],
];

test.each(leadRows)('projectLeads: %s', (_name, sessions, expected) => {
  expect(projectLeads(sessions, 7).map((lead) => lead.id)).toEqual(ids(...expected));
});

// Bug: a consult question's session drawn on a delegate line (wrong colour, wrong side of the tree).
// Tier: High (same pure structure; one case for the line a node hangs off).
test('buildTrees: a consult session hangs off its asker by a consult line', () => {
  const [tree] = buildTrees([
    session(1, 7, null),
    session(2, 7, 1, 'consult'),
    session(3, 7, 1),
    noProject(4, 1, 'consult'),
  ]);
  expect(tree?.nodes.map((node) => [node.session.id, node.via, node.parentId])).toEqual([
    [uuid(1), null, null],
    [uuid(2), 'consult', uuid(1)],
    [uuid(3), 'delegate', uuid(1)],
    [uuid(4), 'consult', uuid(1)],
  ]);
});

const orphan = (id: number, parent: number | null): SessionView => session(id, null, parent);

// Bug: the chief of staff is missing above the trees it started, is drawn over a project it was not
// above, is flattened into the project trees, or an orphan (project deleted) is drawn as one.
// Tier: High (which sessions head the chart's top row is its structure, pure and table-driven).
const chiefRows: Array<
  [
    string,
    Array<SessionView>,
    /** Draws only this project's trees, as the Projects page does. */
    number | undefined,
    Array<{ chief: number; parent: number | null; leads: Array<number> }>,
  ]
> = [
  [
    'a no-project session sits above the two project leads it started',
    [noProject(1, null), session(2, 7, 1), session(3, 8, 1), session(4, 7, 2)],
    undefined,
    [{ chief: 1, parent: null, leads: [2, 3] }],
  ],
  [
    'a no-project session with no children is not drawn',
    [noProject(1, null), noProject(2, null)],
    undefined,
    [],
  ],
  [
    'an orphan (project deleted, not no-project) is not a chief, however many leads it started',
    [orphan(1, null), session(2, 7, 1), session(3, 8, 1)],
    undefined,
    [],
  ],
  [
    'a no-project session dispatched by another nests under it and is not flattened',
    [noProject(1, null), noProject(2, 1), session(3, 7, 2), session(4, 8, 1)],
    undefined,
    [
      { chief: 1, parent: null, leads: [4] },
      { chief: 2, parent: 1, leads: [3] },
    ],
  ],
  [
    'with a project filter the chief stays above that project only',
    [noProject(1, null), session(2, 7, 1), session(3, 8, 1)],
    8,
    [{ chief: 1, parent: null, leads: [3] }],
  ],
  [
    'a no-project session that dispatched only no-project sessions is a chief with no leads',
    [noProject(1, null), noProject(2, 1), noProject(3, 1, 'consult')],
    undefined,
    [{ chief: 1, parent: null, leads: [] }],
  ],
  [
    'with a project filter a chief with no tree under it is not drawn',
    [noProject(1, null), noProject(2, 1)],
    8,
    [],
  ],
];

test.each(chiefRows)('buildChiefs: %s', (_name, sessions, only, expected) => {
  const trees = buildTrees(sessions).filter(
    (tree) => only === undefined || tree.projectId === only,
  );
  const chiefs = buildChiefs(sessions, trees, () => true, { treeless: only === undefined }).map(
    (chief) => ({
      chief: chief.session.id,
      parent: chief.parentId,
      leads: [...chief.leadIds],
    }),
  );
  expect(chiefs).toEqual(
    expected.map((e) => ({
      chief: uuid(e.chief),
      parent: e.parent === null ? null : uuid(e.parent),
      leads: ids(...e.leads),
    })),
  );
});

// Bug: a run with no project anywhere (a chief of staff dispatching no-project agents) missing from
// the chart, which then says nothing is running while it runs (seen live), or kept up after
// everything in it went quiet. Tier: High (which sessions the chart draws).
test('buildChiefs: a chief with no tree is drawn with its kids while it or one of them is shown', () => {
  const sessions = [
    noProject(1, null),
    noProject(2, 1),
    noProject(3, 2),
    noProject(4, null),
    noProject(5, 4),
  ];
  const quiet = new Set([uuid(1), uuid(2), uuid(4), uuid(5)]);
  const chiefs = buildChiefs(sessions, [], (s) => !quiet.has(s.id), { treeless: true });
  expect(
    chiefs.map((chief) => [
      chief.session.id,
      chief.kids.map((kid) => [kid.session.id, kid.parentId]),
    ]),
  ).toEqual([
    [
      uuid(1),
      [
        [uuid(2), uuid(1)],
        [uuid(3), uuid(2)],
      ],
    ],
  ]);
});

// Bug: a no-project session that sits below a chief and started no lead (a consultant, a specialist)
// is left off the chart, or an old finished one stays up for good, or a no-project session in a
// project's tree is drawn a second time as a chief. Tier: High (which sessions the chart draws).
test('buildChiefs: a no-project child of a chief is shown below it while it or anything under it is shown', () => {
  const sessions = [
    noProject(1, null),
    session(2, 7, 1),
    noProject(3, 1, 'consult'),
    noProject(4, 1),
    noProject(5, 4),
    // a no-project session in a project's tree, which started a lead: a tree node, never a chief
    session(6, 8, null),
    noProject(7, 6),
    session(9, 9, 7),
  ];
  const old = new Set([uuid(3), uuid(4)]);
  const chiefs = buildChiefs(sessions, buildTrees(sessions), (s) => !old.has(s.id));
  expect(
    chiefs.map((chief) => [chief.session.id, chief.kids.map((kid) => [kid.session.id, kid.via])]),
  ).toEqual([
    [
      uuid(1),
      [
        [uuid(4), 'delegate'],
        [uuid(5), 'delegate'],
      ],
    ],
  ]);
});

// Bug: a dispatch into another project leaves the two trees side by side with no line between them,
// or a lead under a chief gets a second line, or a line runs to a tree that is not shown. Tier: High
// (which lines the chart draws, pure and table-driven).
const linkRows: Array<
  [
    string,
    Array<SessionView>,
    /** Draws only this project's trees, as the Projects page does. */
    number | undefined,
    Array<{ from: number; to: number; via: 'delegate' | 'consult' }>,
  ]
> = [
  [
    'a cross-project dispatch is a line from the dispatcher, not the lead, to the lead',
    [session(1, 7, null), session(2, 7, 1), session(3, 8, 2)],
    undefined,
    [{ from: 2, to: 3, via: 'delegate' }],
  ],
  [
    'a lead started by a no-project session in a project tree is joined to that session',
    [session(1, 7, null), noProject(2, 1), session(3, 8, 2, 'consult')],
    undefined,
    [{ from: 2, to: 3, via: 'consult' }],
  ],
  [
    'a lead under a chief has the chief line only',
    [noProject(1, null), session(2, 7, 1)],
    undefined,
    [],
  ],
  [
    'with a project filter a line to a tree that is not shown is not drawn',
    [session(1, 7, null), session(2, 8, 1)],
    8,
    [],
  ],
];

test.each(linkRows)('buildLinks: %s', (_name, sessions, only, expected) => {
  const trees = buildTrees(sessions).filter(
    (tree) => only === undefined || tree.projectId === only,
  );
  expect(buildLinks(sessions, trees)).toEqual(
    expected.map((e) => ({ from: uuid(e.from), to: uuid(e.to), via: e.via })),
  );
});

// Bug: the Activity bar listing a finished subtree above a running one, or a child separated from
// its dispatcher. Tier: Low (the user asked for this ordering).
test('orderByActivity puts running trees and branches first, each child after its parent', () => {
  const done = (s: SessionView): SessionView => ({ ...s, state: 'idle', lastOutcome: 'finished' });
  const finishedTree = [done(session(1, 7, null)), done(session(2, 7, 1))];
  // a finished lead whose later child still runs ranks as running, above the finished branch
  const busyTree = [
    done(session(3, 8, null)),
    done(session(4, 8, 3)),
    done(session(5, 8, 3)),
    session(6, 8, 5),
  ];
  expect(
    orderByActivity([finishedTree, busyTree]).map((tree) => tree.map((row) => row.id)),
  ).toEqual([ids(3, 5, 6, 4), ids(1, 2)]);
});
