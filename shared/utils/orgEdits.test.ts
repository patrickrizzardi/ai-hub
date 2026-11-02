import { expect, test } from 'bun:test';
import type { OrgEdit, OrgShape } from '../validation/Org';
import { applyChartEdits, orgEffectOf } from './orgEdits';

/*
 * write_org's batch checker and its account of what a change does (orgEdits.ts). High tier: the
 * checker is the gate that keeps a plan the Design page would refuse out of the owner's Inbox, and
 * the effect is what the owner reads before widening an agent's reach.
 *
 * The chart, by agent id: Planner leads Executor and Researcher; the owner has a line to Planner
 * and to Researcher; Lone is seated with no lines; Reviewer has no seat; agent 99 is not the
 * owner's.
 */

const PLANNER = 1;
const EXECUTOR = 2;
const RESEARCHER = 3;
const REVIEWER = 4;
const LONE = 5;
const STRANGER = 99;

const agents = new Map([
  [PLANNER, 'Planner'],
  [EXECUTOR, 'Executor'],
  [RESEARCHER, 'Researcher'],
  [REVIEWER, 'Reviewer'],
  [LONE, 'Lone'],
]);

const chart: OrgShape = {
  seats: [PLANNER, EXECUTOR, RESEARCHER, LONE],
  lines: [
    { from: PLANNER, to: EXECUTOR, kind: 'delegate' },
    { from: PLANNER, to: RESEARCHER, kind: 'delegate' },
  ],
  ownerLines: [PLANNER, RESEARCHER],
};

const line = (
  op: 'addLine' | 'removeLine',
  from: number,
  to: number,
  kind: 'delegate' | 'consult' = 'delegate',
): OrgEdit => ({ op, from, to, kind });

// Bug caught, one row each: a plan the Design page's own checks refuse reaching the owner's Inbox
// (an agent not the owner's, a second seat, a seat or line or line from the owner that is not there
// to remove, a line to an agent with no seat, to itself, a duplicate, up the chain, a loop, a level
// broken, a kind change the rules refuse, a second line from the owner, an edit that changes
// nothing, a request whose edits undo each other); a refusal not naming its edit or not saying what
// to do; an edit judged against the chart before the batch instead of after the edits before it.
const refusals: Array<[string, Array<OrgEdit>, string]> = [
  [
    'an agent not the owner',
    [{ op: 'addSeat', agentId: STRANGER }],
    "Edit 1 (Add a seat for agent 99): agent 99 is not one of the owner's agents. read_agent lists them with their ids.",
  ],
  [
    'a second seat',
    [{ op: 'addSeat', agentId: PLANNER }],
    'Edit 1 (Add a seat for Planner): Planner already has a seat. Leave this edit out.',
  ],
  [
    'a seat not there',
    [{ op: 'removeSeat', agentId: REVIEWER }],
    'Edit 1 (Remove the seat of Reviewer): Reviewer has no seat, so there is none to remove.',
  ],
  [
    'a line to an agent with no seat',
    [line('addLine', PLANNER, REVIEWER)],
    'Edit 1 (Add a delegate line: Planner → Reviewer): Reviewer has no seat. Add one with an addSeat edit before this one.',
  ],
  [
    'a line to itself',
    [line('addLine', PLANNER, PLANNER)],
    'Edit 1 (Add a delegate line: Planner → Planner): A line cannot run from Planner to itself.',
  ],
  [
    'a duplicate line',
    [line('addLine', PLANNER, EXECUTOR)],
    'Edit 1 (Add a delegate line: Planner → Executor): Planner already has a delegate line to Executor.',
  ],
  [
    'a line up the chain',
    [line('addLine', EXECUTOR, PLANNER)],
    'Edit 1 (Add a delegate line: Executor → Planner): Planner already delegates to Executor. A line back would point up the chain.',
  ],
  [
    'a loop through a seat added earlier in the batch',
    [
      { op: 'addSeat', agentId: REVIEWER },
      line('addLine', EXECUTOR, REVIEWER),
      line('addLine', REVIEWER, PLANNER),
    ],
    'Edit 3 (Add a delegate line: Reviewer → Planner): Planner already delegates down to Reviewer, through Executor. A line back would make a loop.',
  ],
  [
    'a line across one level',
    [line('addLine', EXECUTOR, RESEARCHER)],
    'Edit 1 (Add a delegate line: Executor → Researcher): Researcher sits at level 2, the same as or higher than Executor at level 2. A seat can lead only seats below its own level.',
  ],
  [
    'a line not there to remove',
    [line('removeLine', EXECUTOR, RESEARCHER)],
    'Edit 1 (Remove the delegate line Executor → Researcher): there is no delegate line from Executor to Researcher. view_org shows the lines there are.',
  ],
  [
    'a kind changed to itself',
    [{ op: 'changeLineKind', from: PLANNER, to: EXECUTOR, kind: 'delegate', newKind: 'delegate' }],
    'Edit 1 (Change the line Planner → Executor from delegate to delegate): the line is a delegate line already, so this changes nothing.',
  ],
  [
    'a kind change the rules refuse',
    [
      line('addLine', RESEARCHER, PLANNER, 'consult'),
      { op: 'changeLineKind', from: RESEARCHER, to: PLANNER, kind: 'consult', newKind: 'delegate' },
    ],
    'Edit 2 (Change the line Researcher ↔ Planner from consult to delegate): Planner already delegates to Researcher. A line back would point up the chain.',
  ],
  [
    'a line from the owner to an agent with no seat',
    [{ op: 'addOwnerLine', agentId: REVIEWER }],
    'Edit 1 (Add a line from the owner to Reviewer): Reviewer has no seat. Add one with an addSeat edit before this one.',
  ],
  [
    'a second line from the owner',
    [{ op: 'addOwnerLine', agentId: PLANNER }],
    'Edit 1 (Add a line from the owner to Planner): Planner has a line from the owner already.',
  ],
  [
    'a line from the owner not there to remove',
    [{ op: 'removeOwnerLine', agentId: EXECUTOR }],
    'Edit 1 (Remove the line from the owner to Executor): Executor has no line from the owner, so there is none to remove.',
  ],
  [
    'a line to a seat removed earlier in the batch',
    [{ op: 'removeSeat', agentId: LONE }, line('addLine', PLANNER, LONE)],
    'Edit 2 (Add a delegate line: Planner → Lone): Lone has no seat. Add one with an addSeat edit before this one.',
  ],
  [
    'edits that undo each other',
    [
      { op: 'addSeat', agentId: REVIEWER },
      { op: 'removeSeat', agentId: REVIEWER },
    ],
    'These edits change nothing: the chart after them is the chart as it is now. Leave out the edits that undo each other.',
  ],
];

test.each(refusals)('refuses %s, naming the edit', (_what, edits, refusal) => {
  const result = applyChartEdits(chart, edits, agents);
  expect('refusal' in result ? result.refusal : null).toBe(refusal);
});

// Bug caught: edits applied out of order or one of them dropped; a consult line named in the other
// direction not found; and what the owner reads before approving wrong: a dispatch gained or lost
// left out (the widening the amber box warns of), a seat left with no leader or attached to nothing
// not named, or the hub tools each agent gains or loses through its lines not the ones the grant
// rule (toolsGrantedByLines) hands out.
test('applies the edits in order, and says what the change does', () => {
  const withConsult: OrgShape = {
    ...chart,
    lines: [...chart.lines, { from: LONE, to: PLANNER, kind: 'consult' }],
  };
  const result = applyChartEdits(
    withConsult,
    [
      { op: 'addSeat', agentId: REVIEWER },
      line('addLine', PLANNER, REVIEWER),
      { op: 'changeLineKind', from: PLANNER, to: RESEARCHER, kind: 'delegate', newKind: 'consult' },
      { op: 'removeOwnerLine', agentId: RESEARCHER },
      line('removeLine', PLANNER, LONE, 'consult'),
    ],
    agents,
  );
  const after: OrgShape = {
    seats: [PLANNER, EXECUTOR, RESEARCHER, REVIEWER, LONE],
    lines: [
      { from: PLANNER, to: EXECUTOR, kind: 'delegate' },
      { from: PLANNER, to: RESEARCHER, kind: 'consult' },
      { from: PLANNER, to: REVIEWER, kind: 'delegate' },
    ],
    ownerLines: [PLANNER],
  };
  expect(result).toEqual({ shape: after });

  expect(orgEffectOf(withConsult, after)).toEqual({
    seatsAdded: [REVIEWER],
    seatsRemoved: [],
    dispatchGained: [{ from: PLANNER, to: REVIEWER }],
    dispatchLost: [{ from: PLANNER, to: RESEARCHER }],
    consultGained: [{ from: PLANNER, to: RESEARCHER }],
    consultLost: [{ from: PLANNER, to: LONE }],
    leaderless: [RESEARCHER],
    unattached: [RESEARCHER],
    tools: [
      { agentId: RESEARCHER, gained: ['mcp__hub__consult_agent'], lost: ['mcp__hub__ask_agent'] },
      { agentId: REVIEWER, gained: ['mcp__hub__ask_agent'], lost: [] },
      { agentId: LONE, gained: [], lost: ['mcp__hub__consult_agent'] },
    ],
  });
});
