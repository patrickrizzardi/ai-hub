import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makePlan, makeTask } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';

afterEach(cleanup);

test('Medium: the Plan tab starts collapsed, nests plans under their strategic plan, filters by rolled-up state and opens a child plan in its line (bug: plans open on load, a plan with a parent listed flat, the filter counting card status instead of the rollup, the intent replaced by the old title, or a child plan in Execution that starts open or is not found at its line)', async () => {
  const lines = [
    { key: 'L0', goal: 'Plans show their parent', after: [], exit: ['Every plan nests'] },
    { key: 'L1', goal: 'Find work by state', after: ['L0'], exit: ['One click filters'] },
  ];
  const server = fakeProjectsServer({
    plans: [
      makePlan(1, {
        title: 'Run every project from one board',
        intent: 'One place where Chief steers all work.',
        level: 'strategic',
        rollup: { state: 'doing', cards: 3, cardsDone: 1 },
      }),
      makePlan(2, {
        title: 'You can now see which goal a plan serves',
        intent: 'Chief sees which bigger goal each plan serves.',
        level: 'operational',
        parentPlanId: 1,
        lineKey: 'L0',
        rollup: { state: 'doing', cards: 3, cardsDone: 1 },
      }),
      makePlan(3, {
        title: 'You can now export usage',
        level: 'operational',
        rollup: { state: 'notStarted', cards: 1, cardsDone: 0 },
      }),
    ],
    tasks: [makeTask(10, { planId: 2, title: 'Nest the plans', status: 'done' })],
    styleFields: { 1: { answers: { S7: { lines } } } },
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  await user.click(await screen.findByRole('tab', { name: /Plan/ }));
  const tree = await screen.findByRole('tree', { name: 'Plans' });
  const chapter = within(tree).getByRole('treeitem', {
    name: 'plan #1 One place where Chief steers all work.',
  });
  expect(chapter.getAttribute('aria-expanded')).toBe('false');
  expect(within(tree).queryByRole('treeitem', { name: /plan #2/ })).toBeNull();
  const unlinked = within(tree).getByRole('group', { name: 'Not linked to a strategic plan' });
  expect(within(unlinked).getByText('Export usage')).toBeTruthy();
  expect(within(unlinked).getByText('no intent written')).toBeTruthy();

  await user.click(within(chapter).getByRole('button', { name: 'Show what is under plan #1' }));
  const child = within(tree).getByRole('treeitem', {
    name: 'plan #2 Chief sees which bigger goal each plan serves.',
  });
  expect(within(child).getByText('1.1')).toBeTruthy();
  expect(within(child).getByText('L0')).toBeTruthy();

  const filters = screen.getByRole('group', { name: 'Show plans' });
  expect(
    within(filters)
      .getAllByRole('button')
      .map((button) => button.textContent),
  ).toEqual(['All3', 'Doing2', 'Not started1', 'Done0']);
  await user.click(within(filters).getByRole('button', { name: /Done/ }));
  expect(screen.getByText('No plans are done yet')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Show all plans' }));
  await user.click(within(filters).getByRole('button', { name: /Not started/ }));
  const notStartedTree = screen.getByRole('tree', { name: 'Plans' });
  expect(within(notStartedTree).getByRole('treeitem', { name: /plan #3/ })).toBeTruthy();
  expect(within(notStartedTree).queryByRole('treeitem', { name: /plan #2/ })).toBeNull();
  await user.click(within(filters).getByRole('button', { name: /All/ }));

  const pane = screen.getByRole('complementary', { name: 'The picked item' });
  expect(
    await within(pane).findByText('Execution · 2 lines of effort, 1 plan on them'),
  ).toBeTruthy();
  expect(within(pane).getByText('No plan opened on this line yet.')).toBeTruthy();
  const dropdown = within(pane).getByRole('button', { name: 'Show plan #2 here' });
  expect(dropdown.getAttribute('aria-expanded')).toBe('false');
  await user.click(dropdown);
  expect(within(pane).getByText('Nest the plans')).toBeTruthy();
  await user.click(within(pane).getByRole('button', { name: 'Open plan #2 ›' }));
  expect(within(pane).getByRole('heading', { level: 2 }).textContent).toBe(
    'Chief sees which bigger goal each plan serves.',
  );
  expect(within(pane).getByText('See which goal a plan serves')).toBeTruthy();
  expect(await within(pane).findByText(/, line L0: Plans show their parent/)).toBeTruthy();
});

test("Medium: a plan's own verifier list starts from the org's, saves each tick, and says when a card goes unchecked (bug: switching a plan to its own verifier list starts it empty (the plan silently loses the org's verifiers), a tick sends a partial list or a stale version, an agent outside the plan's project is offered without saying it would fail to start, or a card left with no allowed agent for its lens finishes unchecked without the pane saying so, or the planner's reading of the intent shows its markdown as literal marks)", async () => {
  const server = fakeProjectsServer({
    library: (library) => {
      // executor checks code in the project; planner checks security but is not in the project
      const lenses: Record<number, Partial<(typeof library.agents)[number]>> = {
        1: { verifierLens: 'code' },
        3: { verifierLens: 'security', projectIds: [] },
      };
      library.agents = library.agents.map((agent) => ({ ...agent, ...lenses[agent.id] }));
    },
    orgVerifierIds: [1],
    intentReadings: {
      1: {
        reading: 'I read this as **one export**, not two.',
        unsure: ['Should it run nightly?'],
        writtenAt: '2026-11-01T09:00:00.000Z',
      },
    },
    plans: [makePlan(1, { title: 'Export' })],
    tasks: [makeTask(10, { planId: 1, title: 'Endpoint', verifyLenses: ['security'] })],
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/plan?item=plan-1" />);

  const pane = await screen.findByRole('complementary', { name: 'The picked item' });
  // the reading is markdown: bold becomes an element, not literal asterisks
  expect((await screen.findByText('one export')).tagName).toBe('STRONG');
  await user.click(await within(pane).findByRole('radio', { name: /This plan's own/ }));
  const consequence = await within(pane).findByRole('status');
  expect(consequence.textContent).toContain('No allowed agent carries security');
  expect(consequence.textContent).toContain('When #10 finishes, nobody but its leader checks it.');

  const planner = within(pane).getByRole('checkbox', { name: 'planner' });
  expect(planner.closest('label')?.textContent).toContain('Not in ai-hub: it would fail to start');
  await user.click(planner);
  await waitFor(() => expect(within(pane).queryByText(/No allowed agent carries/)).toBeNull());

  const patches = server.requests.filter((request) => request.method === 'PATCH');
  expect(patches.map((request) => request.body)).toEqual([
    { version: 1, verifierAgentIds: [1] },
    { version: 2, verifierAgentIds: [1, 3] },
  ]);
});

test('Medium: a link to a nested plan opens the plans above it and leaves the rest collapsed (bug: a shared link to a child plan landing on a collapsed chapter with the picked row hidden, or opening every chapter)', async () => {
  const server = fakeProjectsServer({
    plans: [
      makePlan(1, { title: 'First goal', intent: 'First big goal.', level: 'strategic' }),
      makePlan(2, {
        title: 'Child of the first',
        intent: 'Child of the first goal.',
        level: 'operational',
        parentPlanId: 1,
        lineKey: 'L0',
      }),
      makePlan(3, { title: 'Second goal', intent: 'Second big goal.', level: 'strategic' }),
      makePlan(4, {
        title: 'Child of the second',
        intent: 'Child of the second goal.',
        level: 'operational',
        parentPlanId: 3,
        lineKey: 'L0',
      }),
    ],
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/plan?item=plan-2" />);

  const tree = await screen.findByRole('tree', { name: 'Plans' });
  const picked = await within(tree).findByRole('treeitem', { name: /plan #2/ });
  expect(picked.getAttribute('aria-selected')).toBe('true');
  expect(
    within(tree)
      .getByRole('treeitem', { name: /plan #1/ })
      .getAttribute('aria-expanded'),
  ).toBe('true');
  expect(
    within(tree)
      .getByRole('treeitem', { name: /plan #3/ })
      .getAttribute('aria-expanded'),
  ).toBe('false');
  expect(within(tree).queryByRole('treeitem', { name: /plan #4/ })).toBeNull();
});

test('Medium: cancelled plans stay out of the tree, their live children move up, and Show cancelled brings them back (bug: a cancelled plan still crowding the tree, a live plan under a cancelled parent vanishing with it (orphaned), or no way to see the cancelled plans again)', async () => {
  const server = fakeProjectsServer({
    plans: [
      makePlan(1, { title: 'Big', status: 'cancelled' }),
      makePlan(2, { title: 'Small', parentPlanId: 1 }),
      makePlan(3, { title: 'Dropped', parentPlanId: 2, status: 'cancelled' }),
    ],
    tasks: [makeTask(10, { planId: 2, title: 'Write the tables', status: 'inProgress' })],
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/plan" />);

  const tree = await screen.findByRole('tree');
  expect(within(tree).getByRole('treeitem', { name: 'plan #2 Small' })).toBeTruthy();
  expect(within(tree).queryByRole('treeitem', { name: 'plan #1 Big' })).toBeNull();
  expect(within(tree).queryByRole('treeitem', { name: 'plan #3 Dropped' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Show cancelled (2)' }));
  expect(await within(tree).findByRole('treeitem', { name: 'plan #1 Big' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Expand all' }));
  expect(within(tree).getByRole('treeitem', { name: 'plan #3 Dropped' })).toBeTruthy();
});
