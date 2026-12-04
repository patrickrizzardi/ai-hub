import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makePlan, makeTask, makeTodo } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';

afterEach(cleanup);

// Medium tier (the Plan section's flow), the network mocked at the HTTP boundary. Catches: the Plan
// tab missing or not reading the project's plan tree; a picked step that does not write its whole
// chain (step, card, child plan in its parent) to the trail, marks another row as the one viewed,
// or leaves the pane on something else.
test('opening the Plan tab and picking a step writes its chain to the trail and marks its row', async () => {
  const server = fakeProjectsServer({
    plans: [
      makePlan(1, { title: 'Big', level: 'strategic', style: 'okr' }),
      makePlan(2, { title: 'Small', parentPlanId: 1, level: 'operational', style: 'rapid' }),
    ],
    tasks: [
      makeTask(10, { planId: 2, title: 'Write the tables', status: 'done' }),
      makeTask(11, {
        planId: 2,
        title: 'Store the record',
        status: 'inProgress',
        dependsOn: [10],
      }),
    ],
    todos: [
      makeTodo(100, 11, { text: 'Save the measures', done: true }),
      makeTodo(101, 11, { text: 'Run the chain test' }),
    ],
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  await user.click(await screen.findByRole('tab', { name: /Plan/ }));
  const tree = await screen.findByRole('tree', { name: /Plan, from the big plan/ });
  const step = within(tree).getByRole('treeitem', { name: 'Save the measures' });
  await user.click(within(step).getByRole('button', { name: /Save the measures/ }));

  const trail = screen.getByRole('navigation', { name: 'Trail' });
  expect(
    within(trail)
      .getAllByRole('button')
      .map((crumb) => crumb.textContent),
  ).toEqual([
    'Step 1 of 2: Save the measures',
    'Card #11, 2nd of 2 in Small',
    'plan #2, 1st of 1 in Big',
  ]);
  const picked = within(tree).getByRole('treeitem', { current: true });
  expect(picked.getAttribute('aria-label')).toBe('Save the measures');
  expect(within(picked).getByText('viewing')).toBeTruthy();
  expect(within(tree).getAllByRole('treeitem', { current: true })).toHaveLength(1);
  expect(
    within(screen.getByRole('complementary', { name: 'The picked item' })).getByRole('heading', {
      level: 2,
    }).textContent,
  ).toBe('Save the measures');
});

// Bug: switching a plan to its own verifier list starts it empty (the plan silently loses the org's
// verifiers), a tick sends a partial list or a stale version, an agent outside the plan's project
// is offered without saying it would fail to start, or a card left with no allowed agent for its
// lens finishes unchecked without the pane saying so, or the planner's reading of the intent shows
// its markdown as literal marks. Tier: Medium (the Plan tab's one write, PATCH /plans/:id
// verifierAgentIds, through its user flow).
test("a plan's own verifier list starts from the org's, saves each tick, and says when a card goes unchecked", async () => {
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

// Bug: a cancelled plan still crowding the tree, a live plan under a cancelled parent vanishing with
// it (orphaned), or no way to see the cancelled plans again. Tier: Medium (the Plan tab's hide
// cancelled flow).
test('cancelled plans stay out of the tree, their live children move up, and Show cancelled brings them back', async () => {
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
  expect(within(tree).getByRole('treeitem', { name: 'plan #3 Dropped' })).toBeTruthy();
});
